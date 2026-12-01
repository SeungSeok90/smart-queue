import path from 'node:path';
import { config } from 'dotenv';

/**
 * 저장소 루트의 .env 파일을 읽습니다.
 * Docker 등에서 이미 설정된 환경변수는 덮어쓰지 않습니다.
 */
config({ path: path.resolve(import.meta.dirname, '../../../.env'), quiet: true });
