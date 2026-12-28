# Recurly Checkout 테스트 페이지 — PRD

## 1. 개요
Recurly **Sandbox** 사이트와 연동해 단건결제·구독결제·취소·환불·웹훅을 End-to-End로 검증하는 **내부 테스트용 웹 애플리케이션**이다.
카드는 별도 **카드 등록** 화면에서 고객 Account의 Billing Info(Wallet)에 등록해 두고, 결제 시에는 등록된 Billing Info를 선택해 결제한다.
프론트엔드는 Recurly.js로 결제수단(카드 등록 시 카드 / 결제 시 PayPal·Apple Pay)을 토큰화하고, 백엔드(Node.js/Express)는 Recurly API v3(공식 `recurly` Node SDK)로 결제를 처리한다. 모든 결과는 로컬 SQLite에 기록되고, 웹훅으로 상태가 동기화된다.

## 2. 대상 사용자 & 목적
- **사용자**: 결제 연동을 개발·검증하는 내부 개발자/QA (로그인 없음)
- **목적**
  - Recurly.js + API 연동 방식을 실제 코드로 검증 (향후 본 서비스 이식용 레퍼런스)
  - 결제 수단별(카드·PayPal·Apple Pay·3DS) 동작 확인
  - 취소/환불 정책과 웹훅 이벤트 흐름 확인

## 3. 성공 기준
- 카드 등록 화면에서 Billing Info를 추가·삭제할 수 있고, Recurly 관리자 화면의 Account Wallet과 일치한다.
- 등록된 Billing Info를 선택해 단건/구독 결제가 성공하고 Recurly 관리자 화면과 로컬 DB 상태가 일치한다.
- 3DS 테스트 카드로 Challenge 인증 후 결제가 완료된다.
- 구독 취소/해지/재활성화, 인보이스 전액·부분 환불이 UI에서 수행되고 결과가 반영된다.
- Recurly가 보낸 웹훅이 서명 검증을 통과해 저장되고, 관련 로컬 상태가 갱신된다.

## 4. 범위
### 4.1 In scope (MVP)
| 영역 | 내용 |
|---|---|
| 결제수단 | 등록된 카드(Billing Info ID 선택), PayPal, Apple Pay |
| 카드 등록 | 이메일로 Account 조회 → Wallet의 Billing Info 목록·추가(Recurly.js Elements 카드, primary 지정)·삭제 |
| 3-D Secure | Recurly.js `Risk().ThreeDSecure` 기반 Challenge 처리 및 재요청 (카드 등록 · 결제 모두) |
| 단건결제 | Recurly **Item 카탈로그**에서 Item 선택(수량 지정) → Purchase API로 청구 |
| 구독결제 | Sandbox에 **미리 생성된 Plan** 목록을 API로 조회 → 선택 후 구독 생성 |
| 고객 식별 | 이메일·이름 입력 → 이메일로 Account 조회, 없으면 생성 |
| 구독 관리 | 기간 말 취소(cancel), 즉시 해지(terminate: full / partial / none 환불), 취소 철회(reactivate) |
| 단건 관리 | 인보이스 전액 환불, 금액 지정 부분 환불, 미정산 거래 Void |
| 웹훅 | 수신 엔드포인트, `recurly-signature` HMAC 검증, DB 저장, 로그 조회 화면, 이벤트 기반 로컬 상태 갱신 |
| Invoice · Transaction 조회 | Recurly에서 직접 목록 조회(사이트 전체 또는 이메일 Account, 상태·유형 필터, 최신순 최대 200건) + 상세(Line Item, 거래, 원본 JSON) |
| API 로그 | 서버 → Recurly API 요청/응답 payload 기록·검색·조회. 호출을 유발한 앱 요청(예: `POST /api/purchase`) 함께 표시 |
| 저장소 | SQLite (계정·주문·구독·웹훅 이벤트·API 로그) |
| UI | 한국어, 서버 렌더링 없이 정적 HTML + Vanilla JS |

### 4.2 Out of scope
- 실결제(Production) 환경, 실제 사용자 인증/로그인
- Plan/Item 생성·수정 UI (Recurly 관리자 화면에서 수행)
- 구독 일시정지/재개, 플랜 변경(업/다운그레이드), 쿠폰, 세금, 다중 통화
- 웹훅 재처리(replay), 실시간(SSE/WebSocket) 화면 갱신
- 배포 인프라(Docker, CI 등)

## 5. 핵심 사용자 흐름

### 5.0 카드 등록 (Billing Info / Wallet)
1. `/cards.html`에서 이메일 입력 → `GET /api/billing-infos?email=` → Account와 Billing Info 목록 표시 (ID, 카드사, 끝 4자리, 만료일, primary/backup)
2. [카드 등록]: 이름·주소 + Recurly.js Elements 카드 입력 → `token_id` 발급 → `POST /api/billing-infos` `{ email, firstName, lastName, tokenId, primary }`
3. 서버: 이메일로 Account 조회, 없으면 `createAccount`(code `test-` + 랜덤) → `createBillingInfo`(primary 지정 시 `primaryPaymentMethod: true`)
4. 3DS 필요 시 `{ threeDSecureActionTokenId }` 반환 → Challenge 후 결과 토큰과 함께 재요청
5. [삭제]: 확인 대화상자 후 `DELETE /api/accounts/:accountId/billing-infos/:id` → `removeABillingInfo`. 활성 구독에 연결된 카드는 Recurly가 거부할 수 있으며 오류를 화면에 표시

### 5.1 단건결제
1. 사용자가 이메일/이름 입력, Item 선택 및 수량 입력
2. 이메일 입력 시 해당 Account의 Billing Info 목록을 불러와 표시(primary 기본 선택). 없으면 카드 등록 화면 링크(이메일 전달) 표시
3. 결제수단 선택
   - **등록된 카드**: Billing Info ID 선택 → `POST /api/purchase` `{ email, firstName, lastName, billingInfoId, items:[{code, quantity}] }`
   - **PayPal / Apple Pay**: Recurly.js가 `token_id` 발급 → 같은 API에 `tokenId`로 요청
4. 서버
   - `billingInfoId`: 이메일 Account가 있어야 하며 `getABillingInfo`로 소유 확인 → `createPurchase`(account.id, `billingInfoId`, lineItems)
   - `tokenId`: 이메일로 Account 조회(없으면 신규 account code 생성) → `createPurchase`(account.billingInfo.tokenId, lineItems)
5. 3DS 필요 시 서버가 `{ threeDSecureActionTokenId }` 반환 → 프론트에서 Challenge 표시 → 결과 토큰과 함께 재요청
   - 등록된 카드인 경우 서버가 `updateABillingInfo`로 결과 토큰을 Billing Info에 반영한 뒤 재결제
6. 성공 시 인보이스/거래 정보를 DB에 저장하고 결과 화면 표시

### 5.2 구독결제
1. `GET /api/plans`로 Plan 목록(코드, 이름, 금액, 주기) 표시
2. Plan 선택 + 고객정보 + 결제수단 선택 (등록된 카드 / PayPal / Apple Pay, 5.1과 동일)
3. `POST /api/subscribe` → `createPurchase`(subscriptions:[{planCode}], `billingInfoId` 또는 토큰)
4. 3DS 처리 동일, 성공 시 구독·인보이스 저장

### 5.3 관리 화면
- **구독 목록**: 상태(active / canceled / expired / future …), 현재 기간, 금액
  - [기간 말 취소] → `cancelSubscription(timeframe=term_end)`
  - [즉시 해지] → 환불 방식(full / partial / none) 선택 → `terminateSubscription`
  - [취소 철회] → canceled 상태에서만 `reactivateSubscription`
- **결제(인보이스) 목록**: 인보이스 번호, 금액, 상태, 환불액
  - [전액 환불] → `refundInvoice(type=amount, amount=잔여액)`
  - [부분 환불] → 금액 입력 후 `refundInvoice(type=amount)`
  - [Void] → 미정산 거래는 `refundInvoice` 시 Recurly가 자동 void 처리함. 결과 거래 타입(void/refund)을 표시
- [Recurly에서 동기화] 버튼으로 해당 구독/인보이스 최신 상태를 API로 재조회

### 5.4 웹훅
1. Recurly → `POST /webhooks/recurly` (JSON 포맷)
2. `recurly-signature` 헤더(`timestamp,sig1[,sig2]`) 검증: `HMAC-SHA256(secret, "{timestamp}.{rawBody}")`, 허용 오차 5분. 실패 시 401
3. 이벤트를 `webhook_events`에 저장(중복 `id` 무시) 후 즉시 200 응답
4. `object_type`/`id`로 리소스(subscription, invoice, payment/charge_invoice 등)를 API 재조회 → 로컬 상태 갱신
5. 웹훅 로그 화면: 시각, object_type, event_type, 서명 검증 결과, 처리 결과, 원문 JSON 펼침

### 5.5 Invoice · Transaction 조회
1. `/invoices.html`에서 [Invoices] / [Transactions] 탭 선택
2. 필터: 고객 이메일(비우면 사이트 전체 → `listInvoices`/`listTransactions`, 입력 시 `listAccountInvoices`/`listAccountTransactions`), Invoice 상태·유형, Transaction 유형·성공 여부, 건수(20/50/100/200)
3. 첫 페이지만 `created_at` 내림차순으로 조회(로컬 DB 저장 안 함)
4. 행 클릭 → 상세 대화상자: 요약, Invoice의 Line Item·Transaction 목록, 원본 JSON. Invoice ↔ Transaction 링크로 상호 이동

### 5.6 API 로그 (Request / Response payload)
1. Recurly SDK의 HTTP 어댑터(`execute`)를 감싸 모든 API 호출을 `api_logs`에 기록: 메서드, 경로(쿼리 포함), 요청 JSON, 응답 상태·본문, 소요 시간, `X-Request-Id`
2. `AsyncLocalStorage`로 호출을 유발한 앱 요청(예: `POST /api/purchase`, `POST /webhooks/recurly`)을 함께 저장
3. 보안: Authorization 헤더(API Key)는 저장하지 않음. 카드번호는 서버를 거치지 않으므로 기록되지 않음(토큰만)
4. 본문은 256KB까지 저장(초과분 잘림), 최근 2,000건만 보관
5. `/api-logs.html`: 목록(시각, 앱 요청, Recurly 요청, 상태, 소요, 크기, Request ID), 검색, 5초 자동 새로고침, 행 클릭 시 Request/Response payload 나란히 표시, [로그 비우기]

## 6. 데이터 모델 (SQLite)
| 테이블 | 주요 컬럼 |
|---|---|
| `accounts` | id(Recurly id), code, email(UNIQUE), first_name, last_name, created_at |
| (Billing Info) | 로컬에 저장하지 않음 — Recurly Wallet을 항상 API로 조회 |
| `invoices` | id, number, account_id, type(charge/credit), state, total, refundable_amount, currency, kind(one_time/subscription), raw_json, updated_at |
| `transactions` | id, invoice_id, type(purchase/refund/void…), status, amount, payment_method, created_at |
| `subscriptions` | id, uuid, account_id, plan_code, plan_name, state, unit_amount, current_period_ends_at, raw_json, updated_at |
| `webhook_events` | id(event id), object_type, event_type, object_id, signature_valid, processed, error, payload, received_at |
| `api_logs` | id, created_at, app_request, method, path, status, duration_ms, request_id, error, request_body, response_body |

## 7. API (백엔드)
| Method | Path | 설명 |
|---|---|---|
| GET | `/api/config` | 프론트용 공개 설정(publicKey, currency, Apple Pay/PayPal 활성 여부) |
| GET | `/api/items` | Item 목록 (active) |
| GET | `/api/plans` | Plan 목록 (active) |
| GET | `/api/billing-infos?email=` | 이메일 Account와 Billing Info 목록 |
| POST | `/api/billing-infos` | 카드 등록 `{ email, firstName, lastName, tokenId, primary?, threeDSecureActionResultTokenId? }` |
| DELETE | `/api/accounts/:accountId/billing-infos/:id` | Billing Info 삭제 |
| POST | `/api/purchase` | 단건결제 (`billingInfoId` 또는 `tokenId`) |
| POST | `/api/subscribe` | 구독결제 (`billingInfoId` 또는 `tokenId`) |
| GET | `/api/subscriptions` / `/api/invoices` | 로컬 DB 목록 |
| POST | `/api/subscriptions/:id/cancel` · `/terminate` · `/reactivate` | 구독 관리 |
| POST | `/api/invoices/:id/refund` | `{ amount? }` 없으면 전액 |
| POST | `/api/sync/:type/:id` | Recurly에서 재조회 |
| GET | `/api/webhooks` | 웹훅 로그 |
| GET | `/api/remote/invoices` · `/api/remote/transactions` | Recurly 목록 조회 `?email&limit&state&type&success` |
| GET | `/api/remote/invoices/:id` · `/api/remote/transactions/:id` | Recurly 상세 조회 (요약 + 원본 JSON) |
| GET | `/api/api-logs` | API 로그 목록 `?q&limit` (본문 제외, 크기만) |
| GET | `/api/api-logs/:id` | API 로그 상세 (요청/응답 본문) |
| DELETE | `/api/api-logs` | API 로그 전체 삭제 |
| POST | `/webhooks/recurly` | 웹훅 수신 (raw body) |

## 8. 기술 요구사항
- **런타임**: Node.js 22.13+ LTS (내장 `node:sqlite` 사용 → 네이티브 빌드 불필요)
- **백엔드**: Express, `recurly` (Recurly API v3 공식 SDK), `dotenv`
- **프론트**: 정적 HTML/CSS/Vanilla JS, `https://js.recurly.com/v4/recurly.js`
- **환경변수 (`.env`)**
  - `RECURLY_API_KEY` (Private, Sandbox) / `RECURLY_PUBLIC_KEY`
  - `RECURLY_WEBHOOK_SECRET` (웹훅 서명 키)
  - `CURRENCY=USD`, `PORT=3000`
  - `APPLE_PAY_ENABLED`, `APPLE_PAY_COUNTRY=US`, `PAYPAL_ENABLED`, `PAYPAL_BRAINTREE_CLIENT_AUTH`(선택)
- **페이지 구성**: `/` 단건결제 · `/subscribe.html` 구독결제 · `/cards.html` 카드 등록 · `/admin.html` 결제/구독 관리 · `/invoices.html` Invoice·Transaction · `/webhooks.html` 웹훅 로그 · `/api-logs.html` API 로그

### 8.1 사전 준비 (Recurly Sandbox 측)
1. Sandbox 사이트 생성, API Key(Private)·Public Key 발급
2. USD 통화 활성화, Sandbox 게이트웨이(Test Gateway) 연결
3. Item 1개 이상, Plan 1개 이상 생성
4. **Wallet**: 계정당 Billing Info 여러 개 등록과 `billingInfoId` 결제를 위해 사이트의 Wallet 기능 활성화 필요
5. **웹훅**: Integrations → Webhooks에서 엔드포인트 `https://<ngrok>/webhooks/recurly`, **JSON** 포맷, 서명 키 확인
6. **PayPal**: Sandbox에 PayPal(Braintree 또는 PayPal Business sandbox) 게이트웨이 연결
7. **Apple Pay**: HTTPS 공개 도메인(ngrok 고정 도메인 등) 필요. Recurly에서 Apple Pay 활성화, 도메인 인증 파일을 `public/.well-known/apple-developer-merchantid-domain-association`에 배치. Safari/Apple 기기에서만 동작
8. **3DS**: 게이트웨이 3DS 활성화, Recurly 문서의 3DS 테스트 카드 사용

## 9. 비기능 요구사항
- **보안**: Private API Key·웹훅 시크릿은 서버에만 보관(.env, `.gitignore`). 카드 정보는 Recurly.js iframe만 취급(서버는 토큰만 수신)
- **안정성**: 웹훅은 저장 후 즉시 200 응답, 처리 실패는 `error` 컬럼에 기록. 중복 이벤트 멱등 처리
- **오류 표시**: Recurly API 오류(validation, transaction decline)를 메시지·코드와 함께 화면에 표시
- **로깅**: 모든 Recurly API 호출 결과를 콘솔에 요약 출력하고, 요청/응답 payload를 `api_logs`에 저장(5.6)

## 10. 가정 / 미결 사항
- **(기본값)** 로컬 웹훅·Apple Pay 테스트를 위한 공개 HTTPS 주소는 **ngrok** 사용을 가정
- **(기본값)** 신규 Account code는 `test-` + 랜덤 문자열로 생성
- **(기본값)** 부분 환불은 **금액 지정(amount)** 방식만 지원(라인아이템 단위 환불 제외)
- **(기본값)** 즉시 해지 시 `partial`은 Recurly의 일할 계산(prorated) 환불을 그대로 사용
- **(기본값)** 웹훅은 JSON 포맷만 지원(XML 레거시 포맷 미지원)
- **(기본값)** 단건결제 Item 가격은 USD 가격이 등록된 Item만 표시
- PayPal 연동 방식(Braintree vs PayPal Complete)은 Sandbox 게이트웨이 구성에 따라 확정 필요
