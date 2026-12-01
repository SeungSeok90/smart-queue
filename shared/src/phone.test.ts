import { describe, expect, it } from 'vitest';
import { formatPhoneInput, isValidPhone, maskPhoneLast4, normalizePhone } from './phone.js';

describe('phone', () => {
  it('하이픈과 공백을 제거해 정규화한다', () => {
    expect(normalizePhone('010-1234 5678')).toBe('01012345678');
  });

  it('010으로 시작하는 11자리만 허용한다', () => {
    expect(isValidPhone('010-1234-5678')).toBe(true);
    expect(isValidPhone('011-1234-5678')).toBe(false);
    expect(isValidPhone('010-123-4567')).toBe(false);
    expect(isValidPhone('010123456789')).toBe(false);
    expect(isValidPhone('')).toBe(false);
  });

  it('입력 중 자동 하이픈을 넣는다', () => {
    expect(formatPhoneInput('010')).toBe('010');
    expect(formatPhoneInput('0101')).toBe('010-1');
    expect(formatPhoneInput('0101234')).toBe('010-1234');
    expect(formatPhoneInput('01012345')).toBe('010-1234-5');
    expect(formatPhoneInput('0101234567899')).toBe('010-1234-5678');
  });

  it('끝 4자리만 남기고 마스킹한다', () => {
    expect(maskPhoneLast4('5678')).toBe('010-****-5678');
    expect(maskPhoneLast4(null)).toBe('010-****-****');
  });
});

describe('estimateWaitMinutes', () => {
  it('앞 대기 인원과 진행 중 1명을 평균 이용시간으로 계산하고 올림한다', async () => {
    const { estimateWaitMinutes } = await import('./registration.js');
    expect(estimateWaitMinutes(0, false, 5)).toBe(0);
    expect(estimateWaitMinutes(0, true, 5)).toBe(5);
    expect(estimateWaitMinutes(3, true, 4.5)).toBe(18);
    expect(estimateWaitMinutes(1, false, 2.5)).toBe(3);
  });
});
