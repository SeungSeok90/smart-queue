import type { Db } from '../db/prisma.js';
import { MOCK_SCENARIOS, type MockScenario } from './providers/mock-provider.js';

export type MessageMode = 'MOCK' | 'TEST' | 'LIVE';

export interface MessageSettingsValue {
  mode: MessageMode;
  /** TEST/LIVE에서 사용할 업체 이름 (업체 확정 후) */
  provider: string | null;
  /** TEST 모드에서 허용할 수신번호의 HMAC 해시(hex) */
  testRecipientHashes: string[];
  mockScenario: MockScenario;
}

const DEFAULTS: MessageSettingsValue = {
  mode: 'MOCK',
  provider: null,
  testRecipientHashes: [],
  mockScenario: 'SUCCESS',
};

/** system_settings의 message.* 값 (짧게 캐시) */
export class MessageSettings {
  private cache: { at: number; value: MessageSettingsValue } | null = null;

  constructor(
    private readonly db: Db,
    private readonly ttlMs = 3_000,
  ) {}

  invalidate(): void {
    this.cache = null;
  }

  async get(): Promise<MessageSettingsValue> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) return this.cache.value;
    const rows = await this.db.systemSetting.findMany({
      where: { key: { startsWith: 'message.' } },
    });
    const map = new Map(rows.map((r) => [r.key, r.value as unknown]));
    const mode = map.get('message.mode');
    const scenario = map.get('message.mockScenario');
    const hashes = map.get('message.testRecipientHashes');
    const provider = map.get('message.provider');
    const value: MessageSettingsValue = {
      mode: mode === 'TEST' || mode === 'LIVE' ? mode : DEFAULTS.mode,
      provider: typeof provider === 'string' ? provider : null,
      testRecipientHashes: Array.isArray(hashes)
        ? hashes.filter((h): h is string => typeof h === 'string')
        : [],
      mockScenario: MOCK_SCENARIOS.includes(scenario as MockScenario)
        ? (scenario as MockScenario)
        : DEFAULTS.mockScenario,
    };
    this.cache = { at: Date.now(), value };
    return value;
  }
}
