/**
 * 같은 키(전화번호 해시 등)에 대한 요청 횟수 제한 (슬라이딩 윈도)
 *
 * 행사장에서는 여러 기기가 같은 공인 IP를 쓰므로 IP 제한만으로는 부족합니다.
 * 같은 번호로 반복 등록 시도하는 것을 막기 위해 번호 단위로 제한합니다.
 * backend가 1대로 운영되므로 메모리에 보관합니다. (재시작 시 초기화되어도 운영상 문제 없음)
 */
export class KeyedRateLimiter {
  private readonly hits = new Map<string, { t: number; id?: string }[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * 요청을 기록하고 한도 이내면 true
   * requestId가 같으면(같은 요청의 재전송) 한 번으로 셉니다.
   */
  consume(key: string, requestId?: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x.t < this.windowMs);
    if (requestId && recent.some((x) => x.id === requestId)) {
      this.hits.set(key, recent);
      return true;
    }
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push({ t, id: requestId });
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune();
    return true;
  }

  /** 기록하지 않고 한도에 도달했는지만 확인 (도달했으면 true) */
  isLimited(key: string): boolean {
    const t = this.now();
    return (this.hits.get(key) ?? []).filter((x) => t - x.t < this.windowMs).length >= this.limit;
  }

  private prune(): void {
    const t = this.now();
    for (const [k, v] of this.hits) {
      if (v.every((x) => t - x.t >= this.windowMs)) this.hits.delete(k);
    }
  }
}
