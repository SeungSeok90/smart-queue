import {
  DEFAULT_TEXTS,
  isValidPhone,
  maskPhoneLast4,
  normalizePhone,
  type MessageSettingsView,
  type MessageTexts,
} from '@sq/shared';
import type { Db } from '../db/prisma.js';
import { AppError } from '../lib/errors.js';
import { hashPhone, type PiiKeys } from '../lib/pii-crypto.js';
import { MOCK_SCENARIOS } from '../messaging/providers/mock-provider.js';
import type { MessageSettings } from '../messaging/settings.js';
import { confirmPassword } from './admin-guard.js';
import type { ActionContext } from './queue-service.js';

const TEMPLATE_PROVIDER = 'SMS';

/** 문자 문구·발송 모드 설정 (최고관리자) */
export class MessageSettingsService {
  constructor(
    private readonly db: Db,
    private readonly keys: PiiKeys,
    private readonly settings: MessageSettings,
    private readonly opts: {
      liveAllowed: boolean;
      publicBaseUrl: string;
      availableProviders: string[];
    },
  ) {}

  async getTexts(eventId: number): Promise<MessageTexts> {
    const rows = await this.db.messageTemplate.findMany({ where: { eventId, isEnabled: true } });
    const pick = (t: 'REGISTERED' | 'CALLED' | 'CANCELLED') =>
      rows.find((r) => r.messageType === t)?.smsText || DEFAULT_TEXTS[t];
    return { REGISTERED: pick('REGISTERED'), CALLED: pick('CALLED'), CANCELLED: pick('CANCELLED') };
  }

  /** 재호출은 호출 문구를 함께 사용 */
  async saveTexts(eventId: number, texts: MessageTexts, ctx: ActionContext): Promise<MessageTexts> {
    const ev = await this.db.event.findUnique({ where: { id: eventId }, select: { status: true } });
    if (!ev) throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');
    const entries = [
      ['REGISTERED', texts.REGISTERED],
      ['CALLED', texts.CALLED],
      ['RECALLED', texts.CALLED],
      ['CANCELLED', texts.CANCELLED],
    ] as const;
    await this.db.$transaction(
      entries.map(([messageType, smsText]) =>
        this.db.messageTemplate.upsert({
          where: {
            eventId_messageType_provider: { eventId, messageType, provider: TEMPLATE_PROVIDER },
          },
          create: {
            eventId,
            messageType,
            provider: TEMPLATE_PROVIDER,
            smsText,
            updatedBy: ctx.adminUserId,
          },
          update: { smsText, isEnabled: true, updatedBy: ctx.adminUserId },
        }),
      ),
    );
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: 'MESSAGE_TEXTS_UPDATE',
        targetType: 'event',
        targetId: String(eventId),
        ipHash: ctx.ipHash,
      },
    });
    return this.getTexts(eventId);
  }

  private async rawMasked(): Promise<string[]> {
    const row = await this.db.systemSetting.findUnique({
      where: { key: 'message.testRecipientsMasked' },
    });
    return Array.isArray(row?.value) ? (row.value as string[]) : [];
  }

  async view(): Promise<MessageSettingsView> {
    this.settings.invalidate();
    const s = await this.settings.get();
    return {
      mode: s.mode,
      provider: s.provider,
      availableProviders: this.opts.availableProviders,
      liveAllowed: this.opts.liveAllowed,
      mockScenario: s.mockScenario,
      mockScenarios: [...MOCK_SCENARIOS],
      testRecipientsMasked: await this.rawMasked(),
      publicBaseUrl: this.opts.publicBaseUrl,
    };
  }

  private async put(key: string, value: unknown, adminUserId: number) {
    await this.db.systemSetting.upsert({
      where: { key },
      create: { key, value: value as never, updatedBy: adminUserId },
      update: { value: value as never, updatedBy: adminUserId },
    });
  }

  async update(
    input: {
      mode?: 'MOCK' | 'TEST' | 'LIVE';
      mockScenario?: string;
      testRecipients?: string[];
      password?: string;
    },
    ctx: ActionContext,
  ): Promise<MessageSettingsView> {
    if (input.mode === 'LIVE') {
      if (!this.opts.liveAllowed) {
        throw new AppError(
          'FORBIDDEN',
          '서버 설정(MESSAGE_LIVE_ALLOWED)에서 실제 발송이 허용되지 않았습니다.',
        );
      }
      await confirmPassword(this.db, ctx.adminUserId, input.password, ctx.ipHash, 'LIVE_MODE_ON');
    }
    if (input.mockScenario !== undefined && !MOCK_SCENARIOS.includes(input.mockScenario as never)) {
      throw new AppError('VALIDATION_ERROR', '알 수 없는 가짜 발송 시나리오입니다.');
    }
    if (input.mode) await this.put('message.mode', input.mode, ctx.adminUserId);
    if (input.mockScenario)
      await this.put('message.mockScenario', input.mockScenario, ctx.adminUserId);
    if (input.testRecipients) {
      const phones = [...new Set(input.testRecipients.map(normalizePhone).filter(Boolean))];
      if (phones.some((p) => !isValidPhone(p))) throw new AppError('INVALID_PHONE');
      // 테스트 번호는 해시로만 저장하고 화면에는 끝 4자리만 표시
      await this.put(
        'message.testRecipientHashes',
        phones.map((p) => Buffer.from(hashPhone(p, this.keys)).toString('hex')),
        ctx.adminUserId,
      );
      await this.put(
        'message.testRecipientsMasked',
        phones.map((p) => maskPhoneLast4(p.slice(-4))),
        ctx.adminUserId,
      );
    }
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: input.mode === 'LIVE' ? 'LIVE_MODE_ON' : 'MESSAGE_SETTINGS_UPDATE',
        detail: {
          mode: input.mode ?? null,
          mockScenario: input.mockScenario ?? null,
          testRecipients: input.testRecipients?.length ?? null,
        },
        ipHash: ctx.ipHash,
      },
    });
    return this.view();
  }
}
