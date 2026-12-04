/** 메시지 발송 공통 타입 (docs/06-messaging.md 3절) */

export type Channel = 'SMS' | 'LMS' | 'ALIMTALK'; // ALIMTALK은 확장용 (현재 미사용)

/** 내부 발송 상태 */
export type MessageStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'ACCEPTED'
  | 'UNKNOWN'
  | 'SMS_SUCCESS'
  | 'SMS_FAILED'
  | 'FAILED'
  | 'SKIPPED';

export interface SendRequest {
  idempotencyKey: string;
  /** 정규화된 번호 — 메모리에서만 사용, 로그·DB 기록 금지 */
  to: string;
  text: string;
  channel: Channel;
}

export interface SendResult {
  /** 접수 결과일 뿐 최종 결과가 아님 */
  outcome: 'ACCEPTED' | 'REJECTED';
  providerMessageId?: string;
  errorCode?: string;
}

/** 업체에 조회한 최종(또는 중간) 결과 */
export interface StatusResult {
  status: 'ACCEPTED' | 'SMS_SUCCESS' | 'SMS_FAILED';
  providerMessageId: string;
  providerCode: string;
}

export interface WebhookEvent {
  /** 업체 웹훅 고유 ID (중복 수신 방지) */
  eventId: string;
  providerMessageId: string;
  status: 'SMS_SUCCESS' | 'SMS_FAILED' | 'ACCEPTED';
  providerCode: string;
}

export class ProviderTimeoutError extends Error {
  constructor() {
    super('provider timeout');
    this.name = 'ProviderTimeoutError';
  }
}

export class WebhookAuthError extends Error {
  constructor() {
    super('webhook signature invalid');
    this.name = 'WebhookAuthError';
  }
}

export interface MessageProvider {
  readonly name: string;
  readonly capabilities: { lookupByIdempotencyKey: boolean; alimtalk: boolean };
  /** 문자 발송 (길이에 따라 SMS/LMS). 응답이 없으면 ProviderTimeoutError */
  sendSms(req: SendRequest): Promise<SendResult>;
  getMessageStatus(ref: {
    providerMessageId?: string | null;
    idempotencyKey: string;
  }): Promise<StatusResult | null>;
  /** 서명 검증 실패 시 WebhookAuthError */
  handleWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<WebhookEvent[]>;
  /** 확장용: 알림톡을 붙일 때만 구현 */
  sendAlimtalk?(
    req: SendRequest & { templateCode: string; variables: Record<string, string> },
  ): Promise<SendResult>;
}
