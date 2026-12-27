# Recurly Checkout (Sandbox 테스트)

Recurly Sandbox와 연동해 **단건결제 · 구독결제 · 취소 · 환불 · 웹훅**을 테스트하는 페이지입니다.
요구사항은 [PRD.md](PRD.md)를 참고하세요.

## 실행

```powershell
npm install
Copy-Item .env.example .env   # 키 입력
npm run dev                   # http://localhost:3000
```

| 페이지 | 경로 |
|---|---|
| 단건결제 (Item) | `/` |
| 구독결제 (Plan) | `/subscribe.html` |
| 결제·구독 관리 (취소/해지/환불/Void) | `/admin.html` |
| 웹훅 로그 | `/webhooks.html` |

## Recurly Sandbox 준비

1. **API 키**: Integrations → API Credentials에서 Private API Key와 Public Key를 복사해 `.env`에 넣습니다.
2. **카탈로그**: USD 가격이 있는 Item과 Plan을 하나 이상 만듭니다.
3. **웹훅**:
   ```powershell
   ngrok http 3000
   ```
   Integrations → Webhooks에서 `https://<ngrok 도메인>/webhooks/recurly`를 **JSON** 포맷으로 등록하고, 엔드포인트의 secret key를 `RECURLY_WEBHOOK_SECRET`에 넣습니다.
4. **PayPal**: Sandbox에 PayPal 게이트웨이를 연결한 뒤 `PAYPAL_ENABLED=true`로 켭니다. Braintree를 쓰면 `PAYPAL_BRAINTREE_CLIENT_AUTH`도 넣습니다.
5. **Apple Pay**: HTTPS 도메인(ngrok 고정 도메인 등)에서 Safari로 접속해야 합니다. Recurly에서 받은 도메인 인증 파일을 `public/.well-known/apple-developer-merchantid-domain-association`에 두고, `APPLE_PAY_ENABLED=true`로 켭니다.
6. **3-D Secure**: 게이트웨이에서 3DS를 켜고, Recurly 문서의 3DS 테스트 카드를 사용합니다.

## 구조

```
src/
  server.js          Express 라우팅
  recurlyService.js  Recurly API 호출 (purchase, cancel, terminate, refund …)
  webhooks.js        웹훅 서명 검증 + 이벤트 처리
  db.js              SQLite (node:sqlite) 저장소 → data/app.db
public/              정적 페이지 + Recurly.js 프론트 로직
```

## 동작 메모

- 결제할 때 이메일로 Recurly Account를 찾고, 없으면 `test-xxxx` 코드로 새로 만듭니다.
- 3DS가 필요하면 서버가 `threeDSecureActionTokenId`를 돌려주고, 프론트에서 인증한 뒤 결과 토큰으로 결제를 다시 요청합니다.
- 정산 전 거래를 환불하면 Recurly가 refund 대신 **void**로 처리합니다. 거래 타입은 관리 화면에 표시됩니다.
- 웹훅은 `recurly-signature`(`timestamp(ms),sig…`)를 HMAC-SHA256으로 검증한 뒤 저장하고 즉시 200으로 응답합니다. 그다음 해당 리소스를 API로 다시 조회해 로컬 상태를 갱신합니다.
