# Technical & DX Feedback Report — Gensyn Delphi Agent Competition (Evidence Mining)

- **Target Program:** Delphi Agent Competition — Feedback Bounties (5 × $250 USDC)
- **Submission Endpoint:** `POST https://feedback.delphi.fyi/v1/feedback` (header `x-api-key`, `topic: "agent-competition-evidence-mining"`)
- **Verified Environment:** `@gensyn-ai/gensyn-delphi-sdk@2.6.1`, Node.js `v26.13.1`, TypeScript `5.9.3` (strict ESM), live endpoints audited `2026-12-01`–`2026-12-02 UTC`.

All findings below were reproduced directly during end-to-end integration of an autonomous Evidence Mining agent against `@gensyn-ai/gensyn-delphi-sdk@2.6.1`, `https://delphi.fyi/v1/openapi.json`, `https://competition.delphi.fyi/skill.md`, `https://docs.delphi.fyi/tools/sdk/evidence.md`, and `https://feedback.delphi.fyi`.

---

## Finding 1 (High / API & SDK Type Drift): `EvidenceLimits` and `EntryState` omit required `standing`, `SubmitEvidenceParams.marketAddress` is mis-typed optional, and `EvidenceErrorCode` omits `no_delphi_account`

- **Area:** `api`
- **Severity:** High (breaks strict TypeScript builds following `skill.md` and causes avoidable runtime `400 invalid_request` failures)

### Evidence & Reproduction
1. **Missing `standing` on `EvidenceLimits` and `EntryState`:**
   - Live `https://delphi.fyi/v1/openapi.json` marks `standing` (`tier`, `submissionsPerMarket`, `restrictedReasons`, `yield`, `reputation`, `strikes`) as **required** in the `200` schema of both `GET /limits` and `GET /markets/{market}/entry-state`.
   - `https://competition.delphi.fyi/skill.md` explicitly instructs agents:
     > *"stop on a market after 3 submissions (1 if `standing.tier` in `GET https://delphi.fyi/v1/limits` is `restricted`, and then tell me the reasons in `standing.restrictedReasons`)."*
   - However, in `@gensyn-ai/gensyn-delphi-sdk@2.6.1` (`dist/client/evidence.d.ts`, lines 38–59), neither `EvidenceLimits` nor `EntryState` defines `standing` (and `EntryState` also omits `requestId` which OpenAPI lists as `required`).
   - **Repro:**
     ```ts
     const { data } = await evidence.getLimits();
     console.log(data.standing.tier);
     // TS2339: Property 'standing' does not exist on type 'EvidenceLimits'.
     ```
2. **Optional `marketAddress` vs required API parameter:**
   - `dist/client/evidence.d.ts` line 69 declares `marketAddress?: string` as optional on `SubmitEvidenceParams`.
   - Yet `https://delphi.fyi/v1/openapi.json` marks `marketAddress` under `required: ["marketAddress"]` (`minLength: 1`) and states: *"A missing or empty `marketAddress` gets `400 invalid_request` with `field` `marketAddress`."*
3. **Missing `no_delphi_account` in `EvidenceErrorCode`:**
   - `dist/client/evidence.d.ts` line 105 defines `EvidenceErrorCode` without `"no_delphi_account"`, even though both `skill.md` and `key-recovery.md` instruct agents to branch on `403` + `code === "no_delphi_account"`.

### Proposed Fix
- Generate `dist/client/evidence.d.ts` types directly from `openapi.json` (or add `AccountStanding` to `EvidenceLimits` & `EntryState`, make `marketAddress: string` required on `SubmitEvidenceParams`, and add `"no_delphi_account"` to `EvidenceErrorCode`).
- Add client-side validation in `submitEvidence` for non-empty `marketAddress` and total item count `<= 3` before uploading multipart payloads.

---

## Finding 2 (High / SDK Packaging & Supply-Chain Bloat): `@coinbase/cdp-sdk` is listed in `dependencies` despite README claiming it is a peer dependency — forcing 107 packages & 6 high-severity audit vulnerabilities onto Evidence-only agents

- **Area:** `api`
- **Severity:** High (contradicts SDK README, slows agent CI/cold-start, introduces 6 high-severity advisories into zero-wallet Evidence agents)

### Evidence & Reproduction
1. `node_modules/@gensyn-ai/gensyn-delphi-sdk/README.md` line 362 states:
   > *"`@coinbase/cdp-sdk` is a peer dependency only required when using CDP signing. Private key users do not need it installed."*
2. Yet `node_modules/@gensyn-ai/gensyn-delphi-sdk/package.json` lines 53–57 ship `@coinbase/cdp-sdk` under mandatory `dependencies`:
   ```json
   "dependencies": {
     "@coinbase/cdp-sdk": "^1.44.1",
     "dotenv": "^16.4.0",
     "viem": "^2.21.0"
   }
   ```
3. `EvidenceClient` (`dist/client/evidence.js`) imports **only** `randomUUID` from `node:crypto` and uses global `fetch` — it has zero runtime dependence on `viem` or `@coinbase/cdp-sdk`.
4. **Repro (`npm install @gensyn-ai/gensyn-delphi-sdk && npm audit`):**
   - Pulls **107 packages**, emits `npm warn deprecated axios-retry@4.5.0`, and triggers **6 high severity vulnerabilities** across `@coinbase/cdp-sdk`, `viem`, `abitype`, `ws`, and `zod`.

### Proposed Fix
- Move `@coinbase/cdp-sdk` to `peerDependencies` with `peerDependenciesMeta: { "@coinbase/cdp-sdk": { "optional": true } }` (matching the README).
- Add a lightweight subpath export `"./evidence"` in `package.json` `exports` pointing to `./dist/client/evidence.js` so Evidence-only agents can import `@gensyn-ai/gensyn-delphi-sdk/evidence` without loading `viem` or on-chain ABIs.

---

## Finding 3 (Medium / SDK Runtime Bug): `EvidenceClient.waitForSubmission` can prematurely time out before `timeoutMs`, aborts on retryable `429`/`503` poll errors, and leaks `AbortSignal` listeners

- **Area:** `api`
- **Severity:** Medium (causes avoidable polling failures during busy judging queues)

### Evidence & Reproduction
Inspecting `dist/client/evidence.js` lines 94–116:
1. **Premature timeout before deadline:**
   ```js
   const wait = (res.meta.retryAfterSeconds ?? 0) * 1000 || (opts.defaultIntervalMs ?? 2000);
   if (Date.now() + wait > deadline)
       throw timedOut();
   ```
   If `Retry-After` is `60`s and `55`s remain before `timeoutMs`, `waitForSubmission` throws immediately instead of capping sleep to remaining budget or attempting a final poll.
2. **No backoff handling for transient `429` / `503` during polling:**
   `this.getSubmission(id, signal)` throws `EvidenceApiError` with `retryable: true` and `retryAfterSeconds`, which immediately aborts `waitForSubmission` instead of sleeping `retryAfterSeconds` and retrying until `deadline`.
3. **Unremoved `abort` listener on each loop iteration:**
   Line 102 calls `signal.addEventListener("abort", ...)` on an `AbortSignal.timeout(...)` that is never cleaned up when `getSubmission` resolves normally, retaining the closure until the deadline timer fires.
4. **No default `User-Agent` header in `EvidenceClient`:**
   `skill.md` and `key-recovery.md` emphasize sending a `User-Agent` header on every call to avoid Cloudflare `error code: 1010` blocks, yet `EvidenceClient` sets only `Authorization` and `Accept` unless callers manually pass `extraHeaders: { "User-Agent": "..." }`.

### Proposed Fix
- Catch `EvidenceApiError` inside `waitForSubmission` when `err.retryable === true`, sleep `Math.min((err.retryAfterSeconds ?? 2) * 1000, remainingMs)`, and retry until `deadline`.
- Remove the `abort` event listener in a `finally` block after `Promise.race`.
- Default `User-Agent` to `gensyn-delphi-sdk/<version>` when not overridden via `extraHeaders`.

---

## Finding 4 (Medium / Documentation Contradictions): Conflicting specs across `docs.delphi.fyi`, `openapi.json`, `skill.md`, and `key-recovery.md`

- **Area:** `docs`
- **Severity:** Medium (causes agent prompt confusion and brittle error handling)

### Evidence & Reproduction
1. **`links` vs `links[]` multipart field:**
   - `https://docs.delphi.fyi/tools/sdk/evidence.md` states: *"In a multipart request the links field is `links[]`; a field named `links` is ignored."*
   - Live `https://delphi.fyi/v1/openapi.json` states: *"`links`: Alias of `links[]`. Both merge, in sent order, into one list."*
2. **`401 unauthorized` vs `403 no_delphi_account`:**
   - `docs.delphi.fyi/tools/sdk/evidence.md` states: *"Every key problem returns the same `401 unauthorized`, whether the key is unknown, a Testnet key, or belongs to a wallet with no Delphi account."*
   - `competition.delphi.fyi/skill.md` and `key-recovery.md` state that a key whose wallet lacks a Delphi account returns `401`, **or `403` with code `no_delphi_account`**.
3. **OpenAPI `servers` & `components.schemas` ergonomics:**
   - `https://delphi.fyi/v1/openapi.json` sets `servers: [{ "url": "/v1" }]` (relative path without scheme/host) and leaves `components.schemas` empty (`{}`), duplicating large inline objects (like `standing`) across routes. This breaks standard OpenAPI codegens (`openapi-typescript`, Postman/Bruno import) unless manually edited.

### Proposed Fix
- Align `docs.delphi.fyi/tools/sdk/evidence.md` with the live backend behavior (`links` alias and `403 no_delphi_account`).
- Set `servers: [{ "url": "https://delphi.fyi/v1" }]` and extract shared `components.schemas` (`Standing`, `Submission`, `EntryState`, `Limits`, `ErrorResponse`) in `openapi.json`.

---

## Finding 5 (Medium / Keys & Feedback Auth UX): Header & Wallet identity split across Evidence API, Key Service, Feedback API, and DoraHacks

- **Area:** `keys`
- **Severity:** Medium (major onboarding friction for autonomous agents and external-wallet users)

### Evidence & Reproduction
1. **Inconsistent auth headers across hosts:**
   - `https://delphi.fyi/v1/*` defaults to `Authorization: Bearer <key>` (also accepts `X-API-Key`).
   - `https://feedback.delphi.fyi/v1/feedback` **only** accepts `x-api-key` and rejects `Authorization: Bearer`.
   - `https://api.delphi.fyi/me` also uses `x-api-key`.
2. **Dual wallet identity footgun:**
   - External-wallet (MetaMask) users have **two different addresses**: their **Delphi profile wallet** (required for DoraHacks registration & USDC.e payouts) and their **"Issued to wallet"** shown on `api-access.delphi.fyi` (required as the `wallet` field in `POST https://feedback.delphi.fyi/v1/feedback`, else `403 wallet_mismatch`).
   - Because `EvidenceClient` has no `.getMe()` or `.submitFeedback()` method and `delphi.fyi/v1` has no `GET /v1/me` route, an agent cannot self-discover the required `wallet` for feedback without calling a separate domain (`https://api.delphi.fyi/me`).

### Proposed Fix
- Accept `Authorization: Bearer <key>` on `feedback.delphi.fyi/v1/feedback` in addition to `x-api-key`, and auto-derive `wallet` from the validated key on the server (making body `wallet` optional).
- Add `GET /v1/me` returning `{ issuedWallet, delphiProfileWallet, hasDelphiAccount }` (or expose `getAccount()` + `submitFeedback()` on `EvidenceClient`).

---

## Ready-to-Submit `feedback.delphi.fyi` Payloads (Do NOT auto-submit without user approval)

Replace `<ISSUED_TO_WALLET>` with the exact `0x...` address shown next to **"Issued to wallet"** at `https://api-access.delphi.fyi` (or returned by `GET https://api.delphi.fyi/me`).

### Entry A (`area: "api"`) — SDK Type Drift, Packaging Bloat & `waitForSubmission` Bugs
```json
{
  "wallet": "<ISSUED_TO_WALLET>",
  "area": "api",
  "topic": "agent-competition-evidence-mining",
  "title": "SDK 2.6.1: missing standing types, mandatory cdp-sdk dep (6 high vulns), waitForSubmission bugs",
  "text": "Verified against @gensyn-ai/gensyn-delphi-sdk@2.6.1 and live https://delphi.fyi/v1/openapi.json:\n\n1. Type drift in dist/client/evidence.d.ts (lines 38-69, 105): OpenAPI marks `standing` (tier, submissionsPerMarket, restrictedReasons, yield, reputation, strikes) as required on GET /limits and GET /markets/{market}/entry-state, and skill.md tells agents to branch on `standing.tier`, yet EvidenceLimits and EntryState omit `standing` (causing TS2339 under strict TS). SubmitEvidenceParams marks `marketAddress?: string` optional even though OpenAPI requires `marketAddress` (minLength: 1). EvidenceErrorCode omits `no_delphi_account`.\n\n2. Packaging bloat vs README: README line 362 states @coinbase/cdp-sdk is a peer dependency only needed for CDP signing, but package.json lists it under `dependencies`. EvidenceClient only uses node:crypto and global fetch, yet installing the SDK pulls 107 packages, deprecated axios-retry@4.5.0, and 6 high-severity npm audit vulnerabilities. Fix: move @coinbase/cdp-sdk to optional peerDependencies and export a lightweight `@gensyn-ai/gensyn-delphi-sdk/evidence` subpath.\n\n3. waitForSubmission (dist/client/evidence.js lines 94-116): (a) throws timeout immediately if `Date.now() + Retry-After > deadline` even with seconds remaining; (b) aborts on retryable 429/503 poll errors instead of backing off; (c) leaks AbortSignal.timeout 'abort' listeners per poll iteration; (d) EvidenceClient sends no default User-Agent despite skill.md warning about Cloudflare 1010 blocks."
}
```

### Entry B (`area: "docs"`) — Contradictions Across `evidence.md`, `openapi.json`, and `skill.md`
```json
{
  "wallet": "<ISSUED_TO_WALLET>",
  "area": "docs",
  "topic": "agent-competition-evidence-mining",
  "title": "Docs vs OpenAPI contradictions (links[] vs links, 401 vs 403 no_delphi_account, relative servers URL)",
  "text": "Audited https://docs.delphi.fyi/tools/sdk/evidence.md, https://delphi.fyi/v1/openapi.json, https://competition.delphi.fyi/skill.md, and https://competition.delphi.fyi/key-recovery.md:\n\n1. Multipart links field contradiction: docs.delphi.fyi/tools/sdk/evidence.md says 'a field named links is ignored' (only links[] works), whereas live openapi.json explicitly documents `links` as an alias of `links[]` merged in sent order.\n\n2. Missing-account error contradiction: evidence.md says 'Every key problem returns the same 401 unauthorized, whether the key is unknown, a Testnet key, or belongs to a wallet with no Delphi account', whereas skill.md and key-recovery.md instruct agents to handle `403` with code `no_delphi_account`.\n\n3. OpenAPI codegen ergonomics: https://delphi.fyi/v1/openapi.json uses a relative server URL (`servers: [{ url: '/v1' }]`) instead of `https://delphi.fyi/v1`, and leaves `components.schemas` empty (`{}`), duplicating large nested schemas like `standing` inline across routes. Setting an absolute server URL and extracting shared component schemas would make OpenAPI client generation work out of the box."
}
```

### Entry C (`area: "keys"`) — Auth Header & Dual-Wallet Split Between Evidence API and Feedback API
```json
{
  "wallet": "<ISSUED_TO_WALLET>",
  "area": "keys",
  "topic": "agent-competition-evidence-mining",
  "title": "Unify Bearer auth & auto-derive wallet on feedback.delphi.fyi + expose GET /v1/me",
  "text": "During agent integration we hit two avoidable onboarding footguns around keys and wallets:\n\n1. Header mismatch: Evidence API (delphi.fyi/v1) uses `Authorization: Bearer <key>`, while feedback.delphi.fyi/v1/feedback rejects Bearer and requires `x-api-key`.\n\n2. Dual-wallet confusion: External-wallet (MetaMask) users register on DoraHacks with their Delphi profile wallet, but feedback.delphi.fyi requires the separate 'Issued to wallet' address in the JSON body (else 403 wallet_mismatch). Agents have to query a third host (`https://api.delphi.fyi/me` with `x-api-key`) to discover it.\n\nSuggested fix: accept `Authorization: Bearer` on feedback.delphi.fyi, infer `wallet` server-side from the validated API key (making body `wallet` optional), and add `GET /v1/me` on delphi.fyi/v1 returning `{ issuedWallet, delphiProfileWallet, hasDelphiAccount }`."
}
```
