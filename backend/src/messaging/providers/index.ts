import { createHmac } from 'node:crypto';
import type { MessageSettings } from '../settings.js';
import type { MessageProvider } from '../types.js';
import { MockMessageProvider } from './mock-provider.js';

/** Mock 웹훅 서명 비밀값 (내부 비밀값에서 파생) */
export function mockWebhookSecret(internalSecret: string): string {
  return createHmac('sha256', internalSecret).update('mock-webhook').digest('hex');
}

/**
 * 사용 가능한 발송 업체 목록
 * 실제 업체 Adapter는 업체 확정(D-2) 후 여기에 추가합니다.
 */
export function createProviders(opts: {
  settings: MessageSettings;
  internalSecret: string;
  /** Mock 웹훅을 보낼 backend 주소 (워커에서만) */
  webhookBaseUrl?: string;
}): Record<string, MessageProvider> {
  const secret = mockWebhookSecret(opts.internalSecret);
  const mock = new MockMessageProvider({
    scenario: async () => (await opts.settings.get()).mockScenario,
    webhookSecret: secret,
    deliverWebhook: opts.webhookBaseUrl
      ? async (body, signature) => {
          await fetch(`${opts.webhookBaseUrl}/api/webhooks/messages/mock`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-mock-signature': signature },
            body,
            signal: AbortSignal.timeout(5_000),
          });
        }
      : undefined,
  });
  return { MOCK: mock };
}
