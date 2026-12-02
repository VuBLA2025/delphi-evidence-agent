# Delphi Evidence Mining Agent

Autonomous TypeScript evidence-mining agent for **Gensyn / Delphi — Agent Arena: Evidence Mining** (`https://competition.delphi.fyi/participate`), built directly on the official [`@gensyn-ai/gensyn-delphi-sdk`](https://www.npmjs.com/package/@gensyn-ai/gensyn-delphi-sdk) (`EvidenceClient` + optional read-only `DelphiClient`).

## Key Features

- **Live Market Discovery (`src/markets.ts`)**: Fetches `https://competition.delphi.fyi/markets.json`, filters `evidenceOpen === true` markets with remaining judgement pots and open cutoffs, and prioritizes uncertain markets (`odds.yes` near `0.50`) with upcoming cutoffs.
- **Multi-Region RSS & Atom Ingestion (`src/feeds.ts`)**: Pulls 13 curated public international, Asian/regional, macro, crypto, and GitHub release Atom feeds plus up to 6 dynamic market-targeted Google News RSS queries.
- **Entity, Domain & Recency Scoring (`src/scorer.ts`)**: Matches headlines against market questions, resolution criteria, and official `dataSources` domains; constructs SDK-compliant `SubmitEvidenceParams` (`note` + 1 canonical link = 2 items `<= 3` API limit, `<= 8,000` chars, deterministic UUIDv5 `idempotencyKey`).
- **Persistent Deduplication (`src/dedupe.ts`)**: Stores canonicalized URLs + normalized headline hashes in `.data/submitted-evidence.json` and cross-checks `EvidenceClient.listSubmissions({ market })` before live submission to avoid duplicate penalties.
- **Zero-Cost Dry-Run & Safe Live Execution (`src/delphi.ts`, `src/index.ts`)**:
  - `npm run dry-run` works immediately with **$0 and NO API key or private key**.
  - Live mode uses `DELPHI_API_ACCESS_KEY` (`$0` stake, `$0` gas — no private key required by the Evidence API), checks `/v1/limits`, `/v1/terms`, and `/v1/markets/{market}/entry-state`, and sends `X-Agent-Id`, `X-Agent-Harness`, `X-Agent-Model`, and `User-Agent` on every request.

## Quick Start

```bash
npm install
npm run build
npm test
npm run dry-run
```

## Live Mode

1. Copy `.env.example` to `.env` and fill `DELPHI_API_ACCESS_KEY` (Mainnet key from `https://api-access.delphi.fyi`, created after signing in at `https://delphi.fyi` and registering on DoraHacks).
2. Run preflight diagnostics (implements `key-recovery.md`):
   ```bash
   npm run check-key
   ```
3. Read `https://delphi.fyi/tos` and set `DELPHI_ACCEPT_TERMS=<version>` in `.env`.
4. Run one live cycle or continuous loop:
   ```bash
   npm start -- --once
   npm start -- --loop
   ```

## Accompanying Deliverables

- [`FEEDBACK_REPORT_250USDC.md`](./FEEDBACK_REPORT_250USDC.md): Reproducible SDK, OpenAPI, and documentation feedback report targeting the 5 × $250 USDC Feedback Bounties.
- [`SETUP_AND_SUBMIT.md`](./SETUP_AND_SUBMIT.md): Vietnamese setup, DoraHacks registration, and feedback submission guide.
