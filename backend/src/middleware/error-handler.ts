import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, defaultMessage } from '../lib/errors.js';
import { sendError } from '../lib/http.js';

/** 존재하지 않는 API 경로 */
export const apiNotFound: RequestHandler = (_req, res) => {
  sendError(res, 404, 'NOT_FOUND', defaultMessage('NOT_FOUND'));
};

/**
 * 공통 오류 처리
 * 응답에는 오류 코드와 안내 문구만 담고, 내부 오류 내용(Stack Trace, SQL 등)은 서버 로그에만 남깁니다.
 */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  if (res.headersSent) return;

  if (err instanceof AppError) {
    sendError(res, err.status, err.code, err.message);
    return;
  }
  if (err instanceof ZodError) {
    sendError(res, 400, 'VALIDATION_ERROR', defaultMessage('VALIDATION_ERROR'));
    return;
  }
  // express.json() 파싱 오류, 요청 본문 크기 초과 등
  const status =
    (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    sendError(res, 400, 'VALIDATION_ERROR', defaultMessage('VALIDATION_ERROR'));
    return;
  }

  req.log?.error({ err }, 'unhandled error');
  sendError(res, 500, 'INTERNAL_ERROR', defaultMessage('INTERNAL_ERROR'));
};
