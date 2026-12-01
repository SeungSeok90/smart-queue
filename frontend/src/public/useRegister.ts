import { useCallback, useRef, useState } from 'react';
import type { PublicRegistrationSource, RegisterResult } from '@sq/shared';
import { api, ApiError } from '../api/client';
import { uuidV4 } from './uuid';

export type SubmitState =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'checking' }
  | { kind: 'done'; result: RegisterResult }
  | { kind: 'error'; code: string; message: string };

const UNCERTAIN = new Set(['TIMEOUT', 'NETWORK_ERROR']);
const RETRY_DELAYS_MS = [2_000, 4_000];

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 대기 등록 요청
 * - 같은 입력에는 같은 요청 ID를 사용 → 연속 클릭·재시도해도 서버에 1건만 등록
 * - 응답을 받지 못한 경우(결과 불명확) 같은 요청 ID로 다시 확인하고,
 *   확인되지 않으면 성공으로 표시하지 않습니다. (오프라인 저장·자동 재등록 없음)
 */
export function useRegister(publicId: string, source: PublicRegistrationSource) {
  const [state, setState] = useState<SubmitState>({ kind: 'idle' });
  const requestRef = useRef<{ id: string; key: string } | null>(null);
  const inFlight = useRef(false);

  const submit = useCallback(
    async (phone: string, consentVersion: string): Promise<RegisterResult | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      const key = `${phone}|${consentVersion}`;
      if (!requestRef.current || requestRef.current.key !== key) {
        requestRef.current = { id: uuidV4(), key };
      }
      const payload = {
        phone,
        consentAgreed: true,
        consentVersion,
        source,
        clientRequestId: requestRef.current.id,
      };
      const send = () =>
        api<RegisterResult>(`/api/public/events/${encodeURIComponent(publicId)}/register`, {
          method: 'POST',
          body: payload,
        });

      setState({ kind: 'submitting' });
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const result = await send();
            requestRef.current = null; // 다음 방문자는 새 요청 ID
            setState({ kind: 'done', result });
            return result;
          } catch (err) {
            const code = err instanceof ApiError ? err.code : 'NETWORK_ERROR';
            if (UNCERTAIN.has(code) && attempt < RETRY_DELAYS_MS.length) {
              setState({ kind: 'checking' });
              await sleep(RETRY_DELAYS_MS[attempt]!);
              continue;
            }
            if (UNCERTAIN.has(code)) {
              setState({
                kind: 'error',
                code,
                message:
                  '등록 여부를 확인할 수 없습니다. 네트워크 연결을 확인하거나 담당자에게 문의해 주세요.',
              });
            } else {
              setState({
                kind: 'error',
                code,
                message: err instanceof ApiError ? err.message : '등록에 실패했습니다.',
              });
            }
            return null;
          }
        }
      } finally {
        inFlight.current = false;
      }
    },
    [publicId, source],
  );

  const reset = useCallback(() => {
    requestRef.current = null;
    setState({ kind: 'idle' });
  }, []);

  return { state, submit, reset };
}
