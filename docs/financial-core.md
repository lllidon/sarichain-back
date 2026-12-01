# Karsa Financial Core — deployment and operating notes

## Scope

This implementation adds a financial journal and operational workflows for Karsa deposits, bank-transfer review, withdrawal requests, manual bank settlement, rate proposals, and a branded test-only payment landing page.

The journal is append-only. A posted journal is not edited or deleted; corrections must be recorded as a separate reversal journal. Journal lines store integer minor units as decimal strings and are balanced independently for each currency (TOMAN and KARSA, where Karsa is stored at 1e-8 scale).

The existing members.karshaBalance remains a compatibility projection for current storefront and order flows. Deposit and withdrawal operations update it and the existing karsha_wallet_lots / karsha_ledger collections in the same MongoDB transaction. Legacy Karsha credits, debits, decay and migration records are also mirrored into the financial journal.

## Required MongoDB topology

Financial writes require a replica set (or mongos). Standalone MongoDB is deliberately rejected at the financial transaction boundary; the service must not silently fall back to sequential writes.

Recommended environment:

    MONGODB_MODE=replica
    MONGODB_URI=mongodb://mongo1:27017,mongo2:27017,mongo3:27017/sarichain?replicaSet=rs0&retryWrites=true&w=majority

All members of the replica set should be on independent hosts for host-level fault tolerance. A three-process replica set on one machine does not protect against that machine failing. Configure encrypted transport and MongoDB authentication in production. Maintain tested, point-in-time-capable backups separately; replica sets are not backups.

## Test gateway configuration

    FINANCIAL_TEST_GATEWAY_ENABLED=true
    FINANCIAL_TEST_GATEWAY_SECRET=<at-least-32-random-characters>
    FINANCIAL_DATA_ENCRYPTION_KEY=<64-hex-character-AES-256-key>
    PAYMENT_GATEWAY_BASE_URL=https://your-api-host.example
    WEB_BASE_URL=https://your-web-host.example
    callback_url=http://localhost:3001/payment/landing-gateway  # development test-return landing page
    wallet_url=http://localhost:3000/partners?section=wallet   # final wallet destination
    FINANCIAL_DEPOSIT_BANK_NAME=<bank-name>
    FINANCIAL_DEPOSIT_ACCOUNT_HOLDER=<account-holder>
    FINANCIAL_DEPOSIT_CARD_NUMBER=<optional-card-number>
    FINANCIAL_DEPOSIT_IBAN=<optional-iban>
    FINANCIAL_DEPOSIT_ACCOUNT_NUMBER=<optional-account-number>

- Keep FINANCIAL_TEST_GATEWAY_ENABLED=true only in development or an explicitly isolated staging environment.
- The gateway uses an HMAC-derived, opaque token and stores only its SHA-256 hash.
- Bank IBAN and account-holder details are encrypted with AES-256-GCM using FINANCIAL_DATA_ENCRYPTION_KEY; keep this key in a secret manager and back it up separately from the database.
- The landing page is served by NestJS at /payment/test-gateway/:token. The page and its confirm/cancel API calls are same-origin with the backend; the frontend only initiates the deposit and redirects the browser to the backend URL.
- Set PAYMENT_GATEWAY_BASE_URL to the public backend origin (for local development, http://localhost:3001). WEB_BASE_URL remains the public frontend origin for the brand link and fallback wallet URL.
- In development, `callback_url` is the backend-hosted return landing page (for example, `http://localhost:3001/payment/landing-gateway`). After test confirmation or cancellation, the gateway redirects the browser there and appends the opaque `payment_token` query parameter. This is a browser return URL, not a bank webhook or provider callback.
- In development, `wallet_url` is the final customer destination (for example, `http://localhost:3000/partners?section=wallet`). The return landing page retrieves the payment result from the backend, displays a branded receipt, then offers and automatically performs the redirect to `wallet_url`. If `wallet_url` is absent, it falls back to WEB_BASE_URL plus `/partners?section=wallet`.
- The landing page offers only test confirm and cancel actions. It does not collect card data, connect to a bank, or move real money. For a real provider, all payment-initiation and verification requests must be made server-to-server by the backend from its allowlisted static egress IP; the customer's browser must never call the provider API directly.
- Test confirmation posts to the backend and creates journal entries labelled with testMode: true and the test_gateway_clearing account.
- Do not use test-gateway journals as proof of actual bank settlement.
- The production gateway must be a separate provider adapter with signed server-to-server verification, provider transaction identifiers, replay protection, and reconciliation. Do not enable this mock gateway as a substitute.

## Rate lifecycle

The rate proposal endpoint uses a transparent carry-forward adjustment baseline: current published rate multiplied by 1 + adjustmentPercent / 100. A manager can enter an explicit final rate and note; the proposed version is not active until approved. If no rate has ever been published, the initial proposal must include baseRateToman. The initial economic formula and its data sources must be agreed before treating this as an automated market valuation.

Every deposit or withdrawal snapshots the approved rate version and the resulting Toman/Karsa amounts. Later rate changes do not rewrite historic transactions.

## First-time setup

1. Deploy a MongoDB replica set and verify hello.setName is returned by the application's connection.
2. Set MONGODB_MODE=replica and the replica-set URI.
3. Set a random FINANCIAL_TEST_GATEWAY_SECRET of at least 32 characters, a 32-byte AES key encoded as 64 hex characters in FINANCIAL_DATA_ENCRYPTION_KEY, the public PAYMENT_GATEWAY_BASE_URL for the backend-hosted landing page, and the public WEB_BASE_URL for the landing-page brand link. In local development, set `callback_url` to the backend return landing page and `wallet_url` to the final wallet destination.
4. Configure the receiving bank account values above; the customer sees these details before submitting a bank-transfer reference.
5. Enable the test gateway only in a non-production environment.
6. Sign in as an authorized management user.
7. Create an initial rate proposal with baseRateToman and rateTomanPerKarsha, then approve it.
8. Test a deposit using the test gateway, verify that it appears in the customer wallet and financial journal, and test cancellation and duplicate confirmation.
9. Test a bank-transfer deposit, approve/reject it from the panel, and verify duplicate tracking codes are rejected.
10. Test a withdrawal, rejection/release, approval, and manual settlement with a bank tracking code.
11. Run the resumable legacy Karsha ledger backfill from the financial panel until it reports complete. This creates idempotent journal documents for historic ledger rows without changing customer balances.
12. Run a reconciliation of member balances, lots, legacy ledger and financial journal before enabling any real-money operations.

## Important operational limits

- A customer must have a valid approved rate before a deposit or withdrawal can be priced.
- Bank-transfer deposits are credited only after an authorized manager approves the pending request.
- Withdrawal Karsa is reserved at request time. Rejection releases it; approval requires manual bank payout and a tracking code to settle.
- The current implementation does not initiate a bank payout or verify a bank statement automatically.
- The mock gateway is not a real payment gateway.
- The legacy order and checkout payment workflows should be integrated and reconciled against this journal before this financial core is treated as the only accounting source. The backfill preserves historical Karsha ledger movements; it does not retroactively convert historic order Toman payments into bank settlement evidence.


## Wallet deposit amount units

- The member deposit endpoint accepts `amountUnit: "TOMAN"` with integer `amountToman`, or `amountUnit: "KARSA"` with `amountKarsa` up to 8 decimal places.
- A Toman-denominated request converts to Karsa atoms by flooring at the wallet's 1e-8 precision (`FLOOR_TO_1E-8_KARSA`). A Karsa-denominated request calculates the payable integer Toman amount using half-up rounding (`HALF_UP_TO_TOMAN`).
- The deposit stores the original input unit/value, both resulting amounts, the approved rate version, and the rounding mode. The server-side calculation is authoritative; client previews are informational only.
- The same conversion is used for both the test gateway and bank-transfer deposit requests. Bank-transfer customers must pay the calculated Toman amount shown for the request.
- Existing clients that omit `amountUnit` remain backward compatible and are treated as Toman-denominated requests.
