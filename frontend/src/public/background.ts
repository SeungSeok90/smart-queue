import type { CSSProperties } from 'react';

/** 행사 배경 이미지 (글자가 읽히도록 밝은 막을 덮음) */
export function backgroundStyle(url: string | null): CSSProperties | undefined {
  if (!url) return undefined;
  return {
    backgroundImage: `linear-gradient(rgba(248,250,252,0.86), rgba(248,250,252,0.86)), url(${JSON.stringify(url)})`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundAttachment: 'fixed',
  };
}
