import { createHmac, randomUUID } from 'node:crypto';
import { safeEqual } from '../../lib/crypto.js';
import {
  ProviderTimeoutError,
  WebhookAuthError,
  type MessageProvider,
  type SendRequest,
  type SendResult,
  type StatusResult,
  type WebhookEvent,
} from '../types.js';

/**
 * 가짜 문자 발송 (실제로 보내지 않음)
 * docs/06-messaging.md 4절의 시나리오를 재현합니다.
 */
export const MOCK_SCENARIOS = [
  'SUCCESS',
  'FAIL',
  'REJECTED',
  'TIMEOUT',
  'TIMEOUT_LOST',
  'DELAYED',
  'WEBHOOK_DUP',
  'WEBHOOK_REORDER',
] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

interface MockRecord {
  providerMessageId: string;
  idempotencyKey: string;
  final: 'SMS_SUCCESS' | 'SMS_FAILED';
  readyAt: number;
}

export interface MockOptions {
  /** 현재 시나리오 (DB 설정 등에서 매번 읽을 수 있도록 함수) */
  scenario: () => MockScenario | Promise<MockScenario>;
  /** 웹훅 서명 비밀값 */
  webhookSecret: string;
  /** 웹훅 시나리오에서 웹훅을 보낼 함수 (없으면 조회 방식만) */
  deliverWebhook?: (body: string, signature: string) => Promise<void>;
  now?: () => number;
  /** DELAYED 시나리오의 결과 지연(ms) */
  delayMs?: number;
}

export class MockMessageProvider implements MessageProvider {
  readonly name = 'MOCK';
  readonly capabilities = { lookupByIdempotencyKey: true, alimtalk: false };
  /** 테스트 확인용: 실제로 "보낸" 요청 (이 프로세스 메모리에만 존재) */
  readonly sent: SendRequest[] = [];
  private readonly records = new Map<string, MockRecord>();
  private readonly now: () => number;

  constructor(private readonly o: MockOptions) {
    this.now = o.now ?? Date.now;
  }

  sign(body: string): string {
    return createHmac('sha256', this.o.webhookSecret).update(body).digest('hex');
  }

  async sendSms(req: SendRequest): Promise<SendResult> {
    const scenario = await this.o.scenario();
    if (scenario === 'REJECTED') return { outcome: 'REJECTED', errorCode: 'MOCK_INVALID_NUMBER' };

    const existing = [...this.records.values()].find(
      (r) => r.idempotencyKey === req.idempotencyKey,
    );
    if (existing) return { outcome: 'ACCEPTED', providerMessageId: existing.providerMessageId };

    const id = `mock-${randomUUID()}`;
    const final = scenario === 'FAIL' ? 'SMS_FAILED' : 'SMS_SUCCESS';
    const readyAt = this.now() + (scenario === 'DELAYED' ? (this.o.delayMs ?? 5_000) : 0);

    if (scenario === 'TIMEOUT_LOST') throw new ProviderTimeoutError(); // 업체에 도달하지 못함
    this.sent.push(req);
    this.records.set(id, {
      providerMessageId: id,
      idempotencyKey: req.idempotencyKey,
      final,
      readyAt,
    });
    if (scenario === 'TIMEOUT') throw new ProviderTimeoutError(); // 업체는 접수했지만 응답이 끊김

    if ((scenario === 'WEBHOOK_DUP' || scenario === 'WEBHOOK_REORDER') && this.o.deliverWebhook) {
      const ok = JSON.stringify({ eventId: `${id}:done`, messageId: id, status: 'DELIVERED' });
      const accepted = JSON.stringify({
        eventId: `${id}:accepted`,
        messageId: id,
        status: 'ACCEPTED',
      });
      const bodies = scenario === 'WEBHOOK_DUP' ? [ok, ok] : [ok, accepted];
      setTimeout(() => {
        void (async () => {
          for (const b of bodies)
            await this.o.deliverWebhook!(b, this.sign(b)).catch(() => undefined);
        })();
      }, 50);
    }
    return { outcome: 'ACCEPTED', providerMessageId: id };
  }

  async getMessageStatus(ref: {
    providerMessageId?: string | null;
    idempotencyKey: string;
  }): Promise<StatusResult | null> {
    const r = ref.providerMessageId
      ? this.records.get(ref.providerMessageId)
      : [...this.records.values()].find((x) => x.idempotencyKey === ref.idempotencyKey);
    if (!r) return null;
    if (this.now() < r.readyAt) {
      return {
        status: 'ACCEPTED',
        providerMessageId: r.providerMessageId,
        providerCode: 'MOCK_SENDING',
      };
    }
    return {
      status: r.final,
      providerMessageId: r.providerMessageId,
      providerCode: r.final === 'SMS_SUCCESS' ? 'MOCK_DELIVERED' : 'MOCK_FAILED',
    };
  }

  async handleWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<WebhookEvent[]> {
    const sig = String(headers['x-mock-signature'] ?? '');
    if (!sig || !safeEqual(sig, this.sign(rawBody.toString('utf8')))) throw new WebhookAuthError();
    const b = JSON.parse(rawBody.toString('utf8')) as {
      eventId: string;
      messageId: string;
      status: string;
    };
    const status =
      b.status === 'DELIVERED' ? 'SMS_SUCCESS' : b.status === 'FAILED' ? 'SMS_FAILED' : 'ACCEPTED';
    return [
      {
        eventId: b.eventId,
        providerMessageId: b.messageId,
        status,
        providerCode: `MOCK_${b.status}`,
      },
    ];
  }
}
