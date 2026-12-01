# 02. 시스템 아키텍처

## 1. 구성도

```
 [태블릿 /kiosk]  [스마트폰 /register, /queue]  [관리자 PC·태블릿 /admin]
          │                    │                          │
          └──────────── HTTPS + WebSocket ────────────────┘
                               │
                        ┌──────▼──────┐
                        │    Nginx    │  React 빌드 정적 파일 제공
                        │             │  /api, /socket.io → backend 프록시
                        │             │  보안 헤더, 토큰 경로 로그 마스킹
                        └──────┬──────┘
                 ┌─────────────▼─────────────┐
                 │ backend (Express+Socket.IO)│  API, 인증, 비즈니스 로직, 실시간 전송
                 └─────────────┬─────────────┘
                               │            ▲ 내부 알림(HTTP, 내부망 전용)
                               │            │
                 ┌─────────────▼──┐   ┌─────┴────────────┐
                 │   MySQL 8.0    │◄──┤ message-worker   │  Outbox 처리, 발송, 결과 조회,
                 └────────────────┘   │ (별도 프로세스)   │  보유기간 경과 개인정보 파기
                                      └────────┬─────────┘
                                               │ HTTPS
                                       [메시지 발송 업체 API]
```

### 설계 원칙

- **데이터의 원본은 MySQL**입니다. Socket.IO 이벤트는 "변경이 있다"는 신호이고, 화면은 REST로 최신 상태를 다시 받습니다. 공개 통계처럼 작은 값은 이벤트에 직접 담습니다.
- **backend는 1대로 운영**합니다. 목표 규모(동시 접속 300명)에서는 충분하므로 Redis를 쓰지 않습니다. 여러 대로 확장해야 할 때는 Socket.IO Redis Adapter를 추가하면 됩니다.
- **message-worker는 별도 컨테이너**로 운영합니다. 발송 업체 API가 느리거나 장애가 나도 대기열 API에는 영향이 없습니다.
- **워커가 바꾼 발송 결과는 backend 내부 엔드포인트로 알립니다**(`POST /internal/notify`, 내부망 + 공유 비밀키). 이 알림이 실패해도 관리자 화면이 30초마다 다시 조회하므로 결국 맞춰집니다.

## 2. 디렉터리 구조 (예정)

```
smart-queue/
├─ frontend/
│  ├─ src/
│  │  ├─ pages/          kiosk, register, queue, admin/*
│  │  ├─ components/     공통 UI (키패드, 상태 배지, 연결 표시 등)
│  │  ├─ hooks/          useSocket, usePolling, useOnline
│  │  ├─ api/            fetch 래퍼 (timeout, 오류 변환)
│  │  └─ lib/            전화번호 포맷, 시간 포맷
│  └─ index.html, vite.config.ts, tailwind.config.ts
├─ backend/
│  ├─ prisma/            schema.prisma, migrations/
│  ├─ src/
│  │  ├─ config/         환경변수 로드·검증 (Zod)
│  │  ├─ routes/         URL → controller 연결
│  │  ├─ controllers/    요청 파싱, 응답 변환만 담당
│  │  ├─ services/       비즈니스 로직 (queue, registration, event, auth, export…)
│  │  ├─ repositories/   Prisma 접근, 잠금 쿼리(Raw SQL)
│  │  ├─ validators/     Zod 스키마 (shared 패키지에서 가져옴)
│  │  ├─ middleware/     인증, 권한, CSRF, 요청 제한, 오류 처리, 로그 마스킹
│  │  ├─ realtime/       Socket.IO 서버, room 관리, 이벤트 발행
│  │  ├─ messaging/
│  │  │  ├─ providers/   MessageProvider 인터페이스, MockProvider, (추후) SolapiProvider…
│  │  │  ├─ outbox/      작업 생성, 상태 순위 규칙
│  │  │  └─ templates/   변수 치환, SMS/LMS 판정
│  │  ├─ workers/        message-worker 진입점, 보유기간 파기 작업
│  │  ├─ crypto/         AES-GCM, HMAC, 토큰 생성
│  │  └─ utils/
│  └─ tests/             unit, integration(Supertest + 실제 MySQL), concurrency
├─ shared/               프론트·백엔드 공용 타입, Zod 스키마, 전화번호 규칙
├─ docker/               Dockerfile (frontend, backend, worker)
├─ nginx/                dev.conf, prod.conf
├─ docs/
├─ .env.example
├─ docker-compose.yml       (개발)
├─ docker-compose.prod.yml  (운영)
└─ README.md
```

- `shared/`는 npm workspaces로 연결합니다. 전화번호 검증 규칙을 프론트와 백엔드에서 똑같이 쓰기 위해서입니다. 별도 빌드 도구는 추가하지 않습니다.

## 3. 계층별 책임

| 계층       | 하는 일                                                                        | 하지 않는 일        |
| ---------- | ------------------------------------------------------------------------------ | ------------------- |
| Route      | URL, HTTP 메서드, 미들웨어 연결                                                | 로직                |
| Controller | 입력 검증 호출, 서비스 호출, 응답 형식 변환                                    | 트랜잭션, 상태 판단 |
| Service    | 상태 전이 검증, 트랜잭션 경계, Outbox 생성, 감사 로그, 실시간 이벤트 발행 요청 | HTTP 객체 접근      |
| Repository | DB 쿼리, `SELECT … FOR UPDATE`                                                 | 정책 판단           |
| Provider   | 업체 API 호출, 업체 상태 코드 → 내부 상태 변환                                 | 재시도 정책 결정    |
| Worker     | Outbox 조회, 처리 기한(lease) 관리, 재시도, 대체 발송 판단                     | 대기열 상태 변경    |

실시간 이벤트는 **트랜잭션이 커밋된 뒤에만** 발행합니다.

## 4. 기술 스택

| 영역    | 선택                                                                  | 비고                                     |
| ------- | --------------------------------------------------------------------- | ---------------------------------------- |
| 런타임  | Node.js 22 LTS                                                        | 현재 환경에 v22 설치되어 있음            |
| 프론트  | React, TypeScript, Vite, Tailwind CSS, React Router                   |                                          |
| 실시간  | Socket.IO (server/client)                                             |                                          |
| 백엔드  | Express, TypeScript                                                   |                                          |
| DB/ORM  | MySQL 8.0, Prisma                                                     | 잠금 쿼리는 `$queryRaw` 사용             |
| 검증    | Zod                                                                   |                                          |
| 인증    | express-session + MySQL 세션 저장소(직접 구현, admin_sessions 테이블) |                                          |
| 해시    | argon2 (Argon2id)                                                     |                                          |
| 보안    | helmet, express-rate-limit                                            | `csurf`는 지원 종료되어 CSRF는 직접 구현 |
| QR/엑셀 | qrcode, ExcelJS                                                       |                                          |
| 로그    | pino (개인정보 필드 redact 기능 사용)                                 |                                          |
| 테스트  | Vitest, Supertest, Playwright, 부하 테스트는 k6 또는 autocannon       |                                          |
| 배포    | Docker Compose, Nginx, Ubuntu                                         |                                          |

- **버전 확정 시점**: 각 패키지의 정확한 버전, 유지보수 상태, 라이선스는 Phase 2에서 설치할 때 npm 레지스트리로 확인합니다. 확인한 버전은 `package-lock.json`으로 고정합니다.
- **라이선스**: 위 목록은 모두 MIT, Apache-2.0, BSD 계열이며 상업적으로 이용할 수 있습니다. MySQL 서버(GPLv2)는 별도 서버 프로세스로만 쓰므로 소스 공개 의무가 없습니다.

## 5. 환경 분리

| 환경        | 메시지 모드                              | 특징                           |
| ----------- | ---------------------------------------- | ------------------------------ |
| development | MOCK 고정                                | docker-compose.yml, 핫리로드   |
| test        | MOCK 고정                                | 테스트 전용 DB                 |
| production  | MOCK → TEST → LIVE (관리자 확인 후 전환) | docker-compose.prod.yml, HTTPS |

LIVE 모드는 `MESSAGE_LIVE_ALLOWED=true` 환경변수가 **있고**, SUPER_ADMIN이 설정 화면에서 확인 절차를 거쳤을 때만 켜집니다.
