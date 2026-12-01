import type { RealtimeEvent } from '@sq/shared';

/**
 * 대기열 변경 알림 (트랜잭션 커밋 후 호출)
 * 실시간 알림은 "변경이 있다"는 신호이며, 데이터의 원본은 DB입니다.
 * 알림 실패가 업무 처리를 실패시키지 않도록 호출 측은 결과를 기다리지 않습니다.
 */
export interface QueueNotifier {
  /** 특정 대기 건이 바뀌었을 때 (관리자·공개·해당 방문자에게) */
  entryChanged(entryId: number, type: RealtimeEvent): void;
  /** 행사 단위 변경 (신규 등록, 등록 일시 중지 등) */
  eventChanged(publicId: string, type: RealtimeEvent): void;
}

export const noopNotifier: QueueNotifier = {
  entryChanged: () => undefined,
  eventChanged: () => undefined,
};

/** 생성 순서 문제(실시간 서버 ↔ 서비스)를 풀기 위한 위임 객체 */
export class NotifierProxy implements QueueNotifier {
  target: QueueNotifier = noopNotifier;
  entryChanged(entryId: number, type: RealtimeEvent): void {
    this.target.entryChanged(entryId, type);
  }
  eventChanged(publicId: string, type: RealtimeEvent): void {
    this.target.eventChanged(publicId, type);
  }
}
