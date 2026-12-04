import { Router } from 'express';
import path from 'node:path';
import { ASSET_CONTENT_TYPE, ASSET_NAME_PATTERN } from '../lib/assets.js';
import { AppError } from '../lib/errors.js';

/** 행사 로고·배경 이미지 (공개). 파일명 형식이 맞는 것만, 형식은 확장자로 고정 */
export function assetRoutes(dir: string): Router {
  const r = Router();
  r.get('/:name', (req, res, next) => {
    const name = String(req.params['name'] ?? '');
    if (!ASSET_NAME_PATTERN.test(name)) return next(new AppError('NOT_FOUND'));
    const ext = name.split('.').pop()!;
    res.setHeader('Content-Type', ASSET_CONTENT_TYPE[ext]!);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.sendFile(path.join(dir, name), (err) => {
      if (err && !res.headersSent) next(new AppError('NOT_FOUND'));
    });
  });
  return r;
}
