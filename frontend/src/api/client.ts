import { CSRF_HEADER, type ApiResponse, type ErrorCode } from '@sq/shared';

/** API 호출 실패 (서버 응답 오류 또는 네트워크 오류) */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'NETWORK_ERROR' | 'TIMEOUT',
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

/**
 * JSON이 아닌 요청(이미지 업로드, 파일 다운로드)용
 * 실패하면 서버의 안내 문구로 ApiError를 던집니다.
 */
export async function apiRaw(
  path: string,
  options: { method: string; body?: BodyInit; contentType?: string; timeoutMs?: number },
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.contentType) headers['Content-Type'] = options.contentType;
  if (options.method !== 'GET' && csrfToken) headers[CSRF_HEADER] = csrfToken;
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method,
      headers,
      body: options.body,
      credentials: 'same-origin',
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  } catch {
    throw new ApiError(
      'NETWORK_ERROR',
      '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.',
    );
  }
  if (!res.ok) {
    let msg = '처리하지 못했습니다.';
    let code: ErrorCode = 'INTERNAL_ERROR';
    try {
      const b = (await res.json()) as ApiResponse<unknown>;
      if (!b.success) {
        msg = b.error.message;
        code = b.error.code;
      }
    } catch {
      /* 본문 없음 */
    }
    throw new ApiError(code, msg, res.status);
  }
  return res;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * 공통 fetch 래퍼
 * - 요청 제한시간(기본 10초)
 * - 관리자 상태 변경 요청에 CSRF 헤더 자동 추가
 * - 응답을 { success, data | error } 형식으로 해석
 */
export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers[CSRF_HEADER] = csrfToken;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: 'same-origin',
      signal: controller.signal,
    });
  } catch {
    if (controller.signal.aborted) {
      throw new ApiError('TIMEOUT', '응답이 지연되고 있습니다. 네트워크 상태를 확인해 주세요.');
    }
    throw new ApiError(
      'NETWORK_ERROR',
      '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.',
    );
  } finally {
    clearTimeout(timer);
  }

  let body: ApiResponse<T> | undefined;
  try {
    body = (await res.json()) as ApiResponse<T>;
  } catch {
    body = undefined;
  }
  if (body?.success) return body.data;
  if (body && !body.success) throw new ApiError(body.error.code, body.error.message, res.status);
  throw new ApiError('INTERNAL_ERROR', '일시적인 오류가 발생했습니다.', res.status);
}
