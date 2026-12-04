# 08. 보안 및 개인정보

## 1. 개인정보 처리 원칙

| 항목        | 적용                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------- |
| 수집 최소화 | 휴대전화 번호만 수집 (이름 없음)                                                               |
| 동의        | 동의서 본문과 버전을 행사별로 관리하고, 등록마다 consent_logs에 버전과 본문 해시를 기록        |
| 암호화      | AES-256-GCM, 키는 환경변수, 키 버전 관리                                                       |
| 검색        | HMAC-SHA256 (암호화 키와 다른 키)                                                              |
| 표시        | 관리자 화면, 엑셀, 로그 모두 `010-****-1234`                                                   |
| 파기        | 행사 종료 + retention_days가 지나면 워커가 자동 파기 (03 문서 4절)                             |
| 백업        | 백업 보관 기간을 개인정보 보유기간 이하로 설정하고, 오래된 백업은 자동 삭제 (운영 문서에 명시) |
| 문구        | 보유기간, 처리위탁 안내는 운영자가 확정 (D-9)                                                  |

## 2. 키 관리 (환경변수)

| 변수                    | 용도                                        |
| ----------------------- | ------------------------------------------- |
| SESSION_SECRET          | 세션 쿠키 서명                              |
| PHONE_ENC_KEY (+ _V2 …) | 전화번호 암호화                             |
| PHONE_HMAC_KEY          | 전화번호 해시                               |
| TOKEN_ENC_KEY           | 원본 조회 토큰 암호화                       |
| INTERNAL_NOTIFY_SECRET  | 워커 → backend 내부 알림                    |
| MESSAGE_PROVIDER_*      | 업체 API Key, Secret, 발신번호, 발신 프로필 |
| MESSAGE_LIVE_ALLOWED    | 실제 발송 허용 여부                         |

- 키가 없거나 길이가 잘못되면 서버가 **시작하지 않습니다**(Zod로 검증).
- `.env`는 `.gitignore`에 넣고, `.env.example`에는 자리표시 값만 둡니다.
- 키 생성 방법은 README에 안내합니다(`openssl rand -base64 32`).

## 3. 관리자 인증

- Argon2id로 해싱합니다(파라미터는 OWASP 권장값 기준).
- 세션 쿠키: `HttpOnly; Secure; SameSite=Strict; Path=/`, 이름은 `__Host-sq_sid`(운영 환경)
- 로그인 성공 시 세션 ID를 새로 발급합니다(세션 고정 공격 방지).
- 만료: 비활동 8시간, 절대 24시간. 로그아웃 시 DB에서 삭제합니다.
- 실패 제한: 계정별 5회 실패 시 15분 잠금 + IP별 요청 제한. 존재하지 않는 계정도 같은 응답 시간과 메시지로 처리합니다.
- **초기 관리자 생성**: 고정 비밀번호를 소스코드에 넣지 않습니다. CLI 명령(`npm run admin:create`)이 비밀번호를 대화형으로 입력받아 생성합니다.
- 모든 권한 검사는 백엔드 미들웨어(`requireRole`)에서 합니다.

## 4. 웹 보안

| 위협             | 대응                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| SQL Injection    | Prisma 파라미터 바인딩. `$queryRaw`도 태그드 템플릿만 사용하고 `$queryRawUnsafe`는 금지                                              |
| XSS              | React 기본 이스케이프, `dangerouslySetInnerHTML` 금지, CSP 적용, SVG 업로드 금지                                                     |
| CSRF             | SameSite=Strict + 관리자 상태 변경 요청에 `X-CSRF-Token` 헤더 검증(세션 비밀값 기반). 공개 등록 API는 쿠키를 쓰지 않으므로 해당 없음 |
| CORS             | 같은 출처로 운영(Nginx 하나에서 제공). 개발 환경도 Vite 프록시로 같은 출처를 사용하므로 CORS를 열지 않음                             |
| Rate Limit       | 05 문서 3절. 행사장 공용 IP를 고려해 IP 기준은 넉넉하게, 번호·토큰 기준은 엄격하게                                                   |
| 토큰 무작위 대입 | 128비트 토큰(22자) + IP별 없는 토큰 조회 횟수 제한                                                                                   |
| 파일 업로드      | PNG/JPEG/WebP만, 파일 시그니처 검사, 2MB 이하, 이름은 무작위로 변경, 업로드 폴더에서 실행 차단                                       |
| Clickjacking     | `frame-ancestors 'none'`                                                                                                             |

### 보안 헤더 (helmet + Nginx)

```
Content-Security-Policy: default-src 'self'; img-src 'self' data:; connect-src 'self' wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
Strict-Transport-Security: max-age=31536000 (운영)
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

`/q/*`, `/queue/*`, `/api/public/queue/*` 경로에는 추가로 다음 헤더를 붙입니다.

```
Cache-Control: no-store
X-Robots-Tag: noindex, nofollow
```

## 5. 조회 토큰 유출 방지

| 경로              | 대응                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Nginx 접근 로그   | `map`으로 `/q/<token>`, `/queue/<token>`, `/api/public/queue/<token>`을 `[REDACTED]`로 바꾼 로그 형식 사용 (애플리케이션 로그는 구현 완료) |
| 애플리케이션 로그 | pino redact로 요청 경로·헤더·본문의 토큰과 전화번호 제거                                                                                   |
| Referrer          | `Referrer-Policy: no-referrer`                                                                                                             |
| 외부 스크립트     | 사용하지 않음 (CSP로 차단)                                                                                                                 |
| 브라우저 캐시     | `no-store`                                                                                                                                 |
| 검색엔진          | noindex, robots.txt 전체 Disallow (구현 완료)                                                                                              |

## 6. 로그 정책

- 로그에 전화번호, 토큰, 세션 ID, API Key를 남기지 않습니다(redact 대상 목록을 테스트로 검증).
- IP는 해시해서 감사 로그에 저장합니다.
- 감사 로그 대상: 로그인 성공·실패, 모든 상태 변경, 설정 변경, 다운로드(비마스킹 여부·사유), 개인정보 삭제, 초기화, LIVE 모드 전환

## 7. 위험 작업 확인 절차

| 작업                   | 권한 | 확인                               |
| ---------------------- | ---- | ---------------------------------- |
| 비마스킹 엑셀 다운로드 | SA   | 사유 입력 + 감사 로그              |
| 행사 종료              | SA   | 확인창                             |
| 개인정보 즉시 삭제     | SA   | 행사명 직접 입력 + 비밀번호 재입력 |
| 운영 데이터 초기화     | SA   | 행사명 직접 입력 + 비밀번호 재입력 |
| LIVE 발송 모드         | SA   | 환경변수 허용 + 비밀번호 재입력    |

이 작업들을 실제 운영 데이터에 실행하는 것은 사용자의 별도 승인 후에만 진행합니다(개발 지침).

## 8. Phase 7 구현 메모

- 위험 작업(운영 종료, 실제 발송 전환, 전체 번호 엑셀, 개인정보 즉시 삭제, 운영 데이터 초기화)은 본인 비밀번호 재확인. 삭제·초기화는 행사명 재입력 + **종료된 행사에서만**
- 비밀번호 확인 실패도 감사 로그(`DANGER_CONFIRM_FAILED`)에 기록
- 엑셀: 기본 마스킹, 전체 번호는 사유 필수, `EXPORT` / `EXPORT_UNMASKED` 감사 로그, 수식 주입 방지 처리
- 업로드: PNG·JPG·WebP만, 파일 시그니처로 판별(확장자·Content-Type 무시), SVG 차단, 2MB, 무작위 파일명, `backend/uploads/`(Git 제외, `UPLOAD_DIR`로 변경 가능)
- 개인정보 자동 파기: 워커가 시작 시 + 1시간마다 `종료 시각 + 보유기간`이 지난 행사의 전화번호·토큰 암호문을 NULL 처리 (`PURGE_PII_AUTO` 감사 로그). 백업 보관 기간 관리는 Phase 9 운영 문서
- 테스트 번호는 HMAC 해시로만 저장, 화면에는 끝 4자리
