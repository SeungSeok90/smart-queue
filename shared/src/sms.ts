/** 문자 문구·길이 규칙 (화면 미리보기와 발송 워커가 같은 규칙 사용) */

/** 단문 한도 (EUC-KR 기준 바이트) */
export const SMS_MAX_BYTES = 90;
/** 장문 한도 */
export const LMS_MAX_BYTES = 2000;

/** 문자 길이 (한글 등 2바이트, ASCII 1바이트) — 업체별 최종 판정은 Provider에서 조정 */
export function smsBytes(text: string): number {
  let n = 0;
  for (const ch of text) n += (ch.codePointAt(0) ?? 0) < 128 ? 1 : 2;
  return n;
}

export function channelFor(text: string): 'SMS' | 'LMS' {
  return smsBytes(text) <= SMS_MAX_BYTES ? 'SMS' : 'LMS';
}

export type TextMessageType = 'REGISTERED' | 'CALLED' | 'RECALLED' | 'CANCELLED';

/** 기본 문구. 변수: {booth} 부스명, {ticket} 대기번호, {link} 대기현황 링크, {event} 행사명 */
export const DEFAULT_TEXTS: Record<TextMessageType, string> = {
  REGISTERED: '[{booth}] {ticket}번 등록완료. 현황: {link}',
  CALLED: '[{booth}] {ticket}번 차례. 부스로 와주세요 {link}',
  RECALLED: '[{booth}] {ticket}번 차례. 부스로 와주세요 {link}',
  CANCELLED: '[{booth}] {ticket}번 대기가 취소되었습니다',
};

/** 링크가 반드시 들어가야 하는 문자 */
export const NEEDS_LINK: TextMessageType[] = ['REGISTERED', 'CALLED', 'RECALLED'];

export function renderText(
  template: string,
  vars: { booth: string; ticket: number; link: string | null; event: string },
): string {
  return template
    .replaceAll('{booth}', vars.booth)
    .replaceAll('{event}', vars.event)
    .replaceAll('{ticket}', String(vars.ticket))
    .replaceAll('{link}', vars.link ?? '')
    .replace(/\s+$/, '');
}
