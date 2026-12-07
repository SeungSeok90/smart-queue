# Smart Queue System

행사장 체험부스(타로, 포토부스 등)를 위한 **웹 기반 실시간 대기 등록 및 순차 호출 시스템**입니다.
앱 설치 없이 태블릿·스마트폰·PC 브라우저에서 사용합니다.

- 설계 문서: [docs/](docs/README.md)
- 진행 상태: **Phase 8 (통합 테스트·보안 점검) 완료 — 결과: [docs/10-test-report.md](docs/10-test-report.md)**

| 단계 | 내용                                      | 상태    |
| ---- | ----------------------------------------- | ------- |
| 1    | 요구사항 분석 및 설계                     | ✅ 완료 |
| 2    | 기본 개발 환경, DB, 관리자 인증           | ✅ 완료 |
| 3    | 방문자 등록 (태블릿·모바일)               | ✅ 완료 |
| 4    | 관리자 운영 (호출·확인·완료 등)           | ✅ 완료 |
| 5    | 실시간 대기 현황                          | ✅ 완료 |
| 6    | 문자 발송 (Mock → 업체 확정 후 실제 연동) | ✅ 완료 |
| 7    | 행사 환경 설정, QR, 엑셀                  | ✅ 완료 |
| 8    | 통합 테스트 및 보안 점검                  | ✅ 완료 |
| 9    | 배포 및 운영 문서                         | 예정    |

## 구성

```
smart-queue/
├─ shared/     프론트·백엔드 공용 코드 (전화번호 규칙, API 형식, 입력 검증)
├─ backend/    Express + Prisma(MySQL) API 서버
│  ├─ prisma/        DB 스키마와 마이그레이션
│  ├─ scripts/       관리자 계정 생성 명령어
│  ├─ src/           config · controllers · services · repositories · middleware · routes …
│  └─ tests/         자동 테스트 (실제 MySQL 사용)
├─ frontend/   React + Vite + Tailwind CSS 화면
├─ docker/     Docker 이미지 정의
├─ docs/       설계 문서
├─ .env.example
└─ docker-compose.yml   (개발 환경)
```

사용 기술: Node.js 22, TypeScript 6, React 19, Vite 8, Tailwind CSS 4, Express 5, Prisma 7, MySQL 8.0, Zod 4, Argon2id, Vitest

## 로컬 개발 환경

### 준비물

- Node.js 22.12 이상
- MySQL 8.0 (직접 설치하거나 Docker 사용)

### 방법 A. Docker로 실행

```bash
cp .env.example .env
```

`.env`의 `CHANGE_ME` 값과 빈 키를 채웁니다. 키는 아래 명령으로 하나씩 만듭니다.

```bash
openssl rand -base64 32
```

```bash
docker compose up --build
```

- 화면: http://localhost:5173/admin/login
- API: http://localhost:4000/api/health

> Docker 구성은 작성만 되어 있고, 개발 작업 공간에서 Docker를 실행할 수 없어 아직 실제로 띄워 보지 않았습니다. 처음 실행할 때 문제가 있으면 알려 주십시오.

### 방법 B. 직접 실행 (MySQL이 이미 있는 경우)

1. MySQL에 데이터베이스와 사용자를 만듭니다.

```sql
CREATE DATABASE smart_queue CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'sq'@'localhost' IDENTIFIED BY '비밀번호';
GRANT ALL ON smart_queue.* TO 'sq'@'localhost';
```

2. 설치 및 설정

```bash
npm install
```

```bash
cp .env.example .env
```

`.env`의 `DATABASE_URL`과 각 키를 채웁니다.

3. DB 테이블 생성

```bash
npm run db:deploy
```

4. 실행 (터미널 세 개)

```bash
npm run dev:backend
```

```bash
npm run dev:worker
```

```bash
npm run dev:frontend
```

`dev:worker`는 문자 발송 워커입니다. 기본은 **가짜 발송(MOCK)**이라 실제 문자는 나가지 않습니다.

## 관리자 계정 만들기

고정된 초기 비밀번호는 없습니다. 아래 명령을 실행하면 비밀번호를 화면에 보이지 않게 두 번 입력받습니다.

```bash
npm run admin:create -- --username admin --name "운영 책임자" --role SUPER_ADMIN
```

- `--role`: `SUPER_ADMIN`(최고관리자) 또는 `OPERATOR`(운영 담당자, 기본값)
- 비밀번호 규칙: 10자 이상, 영문과 숫자 포함
- 자동화 스크립트에서는 `--password-stdin` 옵션으로 표준입력에서 비밀번호를 읽을 수 있습니다.

## 행사 만들기

관리자 화면 **설정 → 행사**에서 만들고 "운영 시작"을 누르는 것이 기본입니다. (최고관리자만 설정 메뉴가 보입니다.) 아래 명령어로도 만들 수 있습니다.

시각은 한국 시간 기준입니다. `--activate`를 붙이면 바로 운영 중 상태가 됩니다. (운영 중 행사는 1개만 가능)

```bash
npm run event:create -- --name "연말 행사 2026" --booth "타로 체험부스" --starts "2026-12-10 09:00" --ends "2026-12-10 18:00" --activate
```

선택 옵션: `--average-minutes 5` (평균 이용시간), `--max-waiting 300`, `--ticket-start 1`, `--notice "안내 문구"`, `--color "#1D4ED8"`, `--consent-version v1`

실행하면 태블릿 등록 주소(`/kiosk?e=...`)와 모바일 등록 주소(`/register?e=...`)가 출력됩니다. QR코드는 **설정 → QR코드**에서 PNG로 내려받아 현장에 게시합니다.

> 동의서 문구는 임시 문구로 들어갑니다. 운영 전에 확정 문구로 바꿔야 합니다.

## 문자 발송 (현재: 가짜 발송)

- 알림톡 없이 **문자 전용**으로 보냅니다. 등록 완료·호출 문자에 대기현황 링크(`/q/토큰`)가 들어갑니다.
- 기본 모드는 MOCK(가짜 발송)이며, 실제 업체 연동은 업체가 정해진 뒤 추가합니다.
- 문구·발송 모드·테스트 번호·가짜 발송 결과(리허설용)는 **설정 → 문자**에서 바꿉니다. 실제 발송(LIVE)은 서버 `.env`의 `MESSAGE_LIVE_ALLOWED=true`와 비밀번호 재확인이 모두 필요합니다.
- 발송 결과는 관리자 화면의 **메시지 내역**에서 확인합니다.

## 설정 화면 (최고관리자)

| 탭     | 내용                                                                                      |
| ------ | ----------------------------------------------------------------------------------------- |
| 행사   | 기본 정보, 운영 기간, 메인 컬러·로고·배경, 대기열 설정, 동의서·보유기간, 운영 시작·종료   |
| 문자   | 문구 3종과 바이트·단문/장문 미리보기, 발송 정책, 발송 모드, 테스트 번호                   |
| QR코드 | 모바일·태블릿 주소와 QR PNG 다운로드                                                      |
| 데이터 | 엑셀(기본 마스킹), 개인정보 보관 현황, 개인정보 즉시 삭제·운영 데이터 초기화(종료 행사만) |
| 계정   | 관리자 추가·권한·비활성화·비밀번호 재설정                                                 |

## 테스트

테스트는 `smart_queue_test` 데이터베이스만 사용합니다. (다른 DB 이름이면 실행을 거부합니다.)

```sql
CREATE DATABASE smart_queue_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
GRANT ALL ON smart_queue_test.* TO 'sq'@'localhost';
```

기본 접속 주소와 다르면 `TEST_DATABASE_URL` 환경변수로 지정합니다.

```bash
npm test
```

그 밖의 검사 명령:

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm run format:check
```

## 부하 테스트·보안 점검 스크립트

테스트 전용 행사에서, **가짜 발송(MOCK) 모드**일 때만 실행하십시오. 한 컴퓨터에서 보내므로 대상 서버의 IP 요청 한도를 환경변수(`PUBLIC_*_LIMIT_PER_MIN`)로 잠시 올린 뒤 측정합니다.

```bash
LOAD_EVENT_ID=행사공개ID npm run load:register -w @sq/backend
```

```bash
LOAD_EVENT_ID=행사공개ID LOAD_ADMIN_USER=아이디 LOAD_ADMIN_PASSWORD=비밀번호 npm run load:realtime -w @sq/backend
```

```bash
DATABASE_URL=mysql://... npm run load:worker -w @sq/backend
```

```bash
LOAD_EVENT_ID=행사공개ID npm run check:security -w @sq/backend
```

- 대상 주소는 `LOAD_BASE_URL`(기본 `http://127.0.0.1:4000`)로 지정합니다.
- `check:security`에 `LOAD_RATE=1`을 붙이면 요청 한도도 점검합니다. 이때 점검한 컴퓨터의 IP는 잠시 등록이 차단됩니다.

## 보안 관련 기본 동작

- 관리자 비밀번호: Argon2id 해시로 저장
- 세션: DB 저장(서버 재시작 후에도 유지), 세션 ID는 해시로만 저장, 비활동 8시간·절대 24시간 만료
- 쿠키: `HttpOnly`, `SameSite=Strict`, 운영 환경에서 `Secure` + `__Host-` 접두사
- CSRF: 상태 변경 요청에 `X-CSRF-Token` 헤더 필수
- 로그인 5회 실패 시 15분 잠금, IP 기준 요청 제한
- 로그에서 비밀번호·쿠키·토큰·전화번호 자동 제거
- 필수 환경변수가 없거나 잘못되면 서버가 시작되지 않음
