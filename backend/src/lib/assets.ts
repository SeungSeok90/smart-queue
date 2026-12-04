import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';

export const ASSET_MAX_BYTES = 2 * 1024 * 1024;
export const ASSET_NAME_PATTERN =
  /^[A-Za-z0-9]{22}-(logo|background)-[a-f0-9]{16}\.(png|jpg|webp)$/;

export const ASSET_CONTENT_TYPE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
};

/** 파일 내용(시그니처)으로 이미지 형식 판별 — 확장자·MIME 신고값은 믿지 않음. SVG 등은 거부 */
export function detectImage(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (
    buf.length > 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf.length > 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'webp';
  return null;
}

export function resolveUploadDir(configured: string | undefined): string {
  return configured ?? path.resolve(import.meta.dirname, '../../uploads');
}

export async function saveAsset(
  dir: string,
  publicId: string,
  kind: 'logo' | 'background',
  buf: Buffer,
): Promise<string> {
  if (buf.length === 0) throw new AppError('VALIDATION_ERROR', '파일이 비어 있습니다.');
  if (buf.length > ASSET_MAX_BYTES)
    throw new AppError('VALIDATION_ERROR', '이미지는 2MB 이하만 올릴 수 있습니다.');
  const ext = detectImage(buf);
  if (!ext) throw new AppError('VALIDATION_ERROR', 'PNG, JPG, WebP 이미지만 올릴 수 있습니다.');
  await mkdir(dir, { recursive: true });
  const name = `${publicId}-${kind}-${randomBytes(8).toString('hex')}.${ext}`;
  await writeFile(path.join(dir, name), buf, { mode: 0o640 });
  return name;
}

export async function removeAsset(dir: string, name: string | null): Promise<void> {
  if (!name || !ASSET_NAME_PATTERN.test(name)) return;
  await unlink(path.join(dir, name)).catch(() => undefined);
}

export function assetUrl(name: string | null): string | null {
  return name ? `/api/public/assets/${name}` : null;
}
