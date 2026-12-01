import type { Response } from 'express';
import type { ApiFailure, ApiSuccess, ErrorCode } from '@sq/shared';

export function sendOk<T>(res: Response, data: T, status = 200): void {
  const body: ApiSuccess<T> = { success: true, data };
  res.status(status).json(body);
}

export function sendError(res: Response, status: number, code: ErrorCode, message: string): void {
  const body: ApiFailure = { success: false, error: { code, message } };
  res.status(status).json(body);
}
