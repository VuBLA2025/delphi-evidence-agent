import {
  DelphiClient,
  EvidenceApiError,
  EvidenceClient,
  TermsNotAcceptedError,
  type EvidenceResult,
  type Submission,
} from "@gensyn-ai/gensyn-delphi-sdk";
import { canonicalizeUrl, normalizeHeadline } from "./dedupe.js";
import type {
  AgentConfig,
  EntryStateWithStanding,
  EvidenceCandidate,
  EvidenceLimitsWithStanding,
} from "./types.js";

export interface KeyDiagnosticResult {
  ok: boolean;
  evidenceStatus: number;
  evidenceCode?: string;
  keyServiceStatus?: number;
  issuedWallet?: string;
  limits?: EvidenceLimitsWithStanding;
  guidance: string;
}

export interface SubmissionOutcome {
  action: "submitted" | "skipped_entry_state" | "skipped_remote_duplicate" | "rejected" | "error";
  marketAddress: string;
  submissionId?: string;
  status?: string;
  reason: string;
  submission?: Submission;
}

export class DelphiEvidenceService {
  readonly client: EvidenceClient;
  private readonly config: AgentConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: AgentConfig, fetchFn: typeof fetch = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
    this.client = new EvidenceClient({
      baseUrl: config.evidenceBaseUrl,
      apiKey: config.apiKey,
      agentId: config.agentId,
      agentHarness: config.agentHarness,
      agentModel: config.agentModel,
      extraHeaders: {
        "User-Agent": config.userAgent,
      },
      fetch: fetchFn,
    });
  }

  /**
   * Optional read-only on-chain status check when DELPHI_PRIVATE_KEY is supplied.
   * Evidence mining itself requires $0 stake and NO private key.
   */
  async readOptionalWalletSummary(): Promise<{ address: string; usdcBalance: string } | null> {
    if (!this.config.privateKey) return null;
    const delphi = new DelphiClient({
      network: "mainnet",
      signerType: "private_key",
      privateKey: this.config.privateKey,
      apiKey: this.config.apiKey || undefined,
    });
    const signer = await delphi.getSigner();
    const { balance, decimals } = await delphi.getErc20BalanceWithDecimals();
    const whole = balance / 10n ** BigInt(decimals);
    const frac = (balance % 10n ** BigInt(decimals)).toString().padStart(decimals, "0").slice(0, 2);
    return {
      address: signer.address,
      usdcBalance: `${whole}.${frac} USDC.e`,
    };
  }

  /**
   * Implements https://competition.delphi.fyi/key-recovery.md diagnostic matrix.
   */
  async diagnoseAccess(): Promise<KeyDiagnosticResult> {
    if (!this.config.apiKey) {
      return {
        ok: false,
        evidenceStatus: 0,
        guidance:
          "DELPHI_API_ACCESS_KEY is empty. Sign in at https://delphi.fyi first, then create a Mainnet key at https://api-access.delphi.fyi and put it in .env.",
      };
    }

    try {
      const { data } = await this.client.getLimits();
      const limits = data as EvidenceLimitsWithStanding;
      const tier = limits.standing?.tier ?? "unknown";
      const restricted = limits.standing?.restrictedReasons?.join(", ");
      return {
        ok: tier !== "blocked",
        evidenceStatus: 200,
        limits,
        guidance:
          tier === "restricted"
            ? `Access OK (tier=restricted, reasons=${restricted || "unspecified"}, submissionsPerMarket=${limits.submissionsPerMarket}, leftThisHour=${limits.submitsLeftThisHour}).`
            : `Access OK (tier=${tier}, submissionsPerMarket=${limits.submissionsPerMarket}, leftThisHour=${limits.submitsLeftThisHour}/${limits.submitsPerHour}).`,
      };
    } catch (err) {
      if (!(err instanceof EvidenceApiError)) {
        return {
          ok: false,
          evidenceStatus: 0,
          guidance: `Unexpected error calling /v1/limits: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      // Cross-check https://api.delphi.fyi/me per key-recovery.md
      let keyServiceStatus: number | undefined;
      let issuedWallet: string | undefined;
      try {
        const meRes = await this.fetchFn("https://api.delphi.fyi/me", {
          headers: {
            "x-api-key": this.config.apiKey,
            "User-Agent": this.config.userAgent,
          },
          signal: AbortSignal.timeout(8_000),
        });
        keyServiceStatus = meRes.status;
        if (meRes.ok) {
          const body = (await meRes.json()) as { wallet?: string };
          issuedWallet = body.wallet;
        }
      } catch {
        // Best-effort secondary check
      }

      if ((err.status === 401 || err.code === "no_delphi_account") && keyServiceStatus === 200) {
        return {
          ok: false,
          evidenceStatus: err.status,
          evidenceCode: err.code,
          keyServiceStatus,
          issuedWallet,
          guidance: `Key is valid (issued to ${issuedWallet ?? "unknown wallet"}) but has no Delphi account yet. Sign in once at https://delphi.fyi with the SAME login method used on api-access.delphi.fyi, wait 60s, and retry.`,
        };
      }
      if (err.status === 401 && keyServiceStatus === 401) {
        return {
          ok: false,
          evidenceStatus: 401,
          evidenceCode: err.code,
          keyServiceStatus,
          guidance:
            "Key is invalid, inactive, or a Testnet key. Create a Mainnet key at https://api-access.delphi.fyi.",
        };
      }
      if (err.status === 404) {
        return {
          ok: false,
          evidenceStatus: 404,
          evidenceCode: err.code,
          keyServiceStatus,
          issuedWallet,
          guidance:
            "Account has no competition evidence access yet. Register on DoraHacks (https://dorahacks.io/hackathon/delphi-agent-competition2/detail) with your Delphi profile wallet and wait up to 15-20 minutes for sync.",
        };
      }
      if (err instanceof TermsNotAcceptedError || err.code === "terms_not_accepted") {
        return {
          ok: false,
          evidenceStatus: 403,
          evidenceCode: "terms_not_accepted",
          keyServiceStatus,
          issuedWallet,
          guidance:
            "Competition terms not accepted yet. Review https://delphi.fyi/tos and set DELPHI_ACCEPT_TERMS=<version> in .env.",
        };
      }

      return {
        ok: false,
        evidenceStatus: err.status,
        evidenceCode: err.code,
        keyServiceStatus,
        issuedWallet,
        guidance: `Evidence API returned HTTP ${err.status} (${err.code}): ${err.message}`,
      };
    }
  }

  /**
   * Checks GET /v1/terms. Only accepts terms when DELPHI_ACCEPT_TERMS explicitly
   * matches the current terms version (never silently auto-accepts legal terms).
   */
  async ensureTermsAccepted(): Promise<{ accepted: boolean; version: string; url: string }> {
    const { data: terms } = await this.client.getTerms();
    if (terms.acceptedAt) {
      return { accepted: true, version: terms.version, url: terms.url };
    }

    if (this.config.acceptTermsVersion === terms.version) {
      await this.client.acceptTerms(terms.version);
      return { accepted: true, version: terms.version, url: terms.url };
    }

    return { accepted: false, version: terms.version, url: terms.url };
  }

  /**
   * Safe live submission flow:
   * 1. Check GET /v1/markets/{market}/entry-state
   * 2. Check GET /v1/submissions?market={market} for cross-agent account duplicates
   * 3. Submit via POST /v1/submissions with automatic/deterministic Idempotency-Key
   * 4. Optionally poll waitForSubmission
   */
  async submitCandidate(candidate: EvidenceCandidate): Promise<SubmissionOutcome> {
    const marketAddress = candidate.payload.marketAddress;

    // 1. Entry state check so we never waste a slot on a closed/capped market
    const entryRes = await this.client.getEntryState(marketAddress);
    const entry = entryRes.data as EntryStateWithStanding;

    if (!entry.canSubmit || entry.remainingOnMarket <= 0) {
      return {
        action: "skipped_entry_state",
        marketAddress,
        reason: `Entry blocked (canSubmit=${entry.canSubmit}, remaining=${entry.remainingOnMarket}, reason=${entry.reason ?? "none"})`,
      };
    }

    // 2. Check existing account submissions on this market to avoid duplicate penalties
    const existingRes = await this.client.listSubmissions({
      market: marketAddress,
      limit: 20,
    });
    const targetUrl = canonicalizeUrl(candidate.item.canonicalUrl);
    const targetHeadline = normalizeHeadline(candidate.item.title);

    for (const prev of existingRes.data.items) {
      const prevUrls = (prev.links ?? []).map(canonicalizeUrl);
      if (prevUrls.includes(targetUrl)) {
        return {
          action: "skipped_remote_duplicate",
          marketAddress,
          submissionId: prev.id,
          reason: `Account already submitted URL ${targetUrl} in submission ${prev.id}`,
        };
      }
      if (prev.note && normalizeHeadline(prev.note).includes(targetHeadline) && targetHeadline.length >= 20) {
        return {
          action: "skipped_remote_duplicate",
          marketAddress,
          submissionId: prev.id,
          reason: `Account already submitted matching headline in submission ${prev.id}`,
        };
      }
    }

    // 3. Submit via official SDK
    try {
      const submitRes: EvidenceResult<Submission> = await this.client.submitEvidence(
        candidate.payload,
      );
      const sub = submitRes.data;

      if (sub.status === "rejected") {
        return {
          action: "rejected",
          marketAddress,
          submissionId: sub.id,
          status: sub.status,
          reason: `Submission ${sub.id} rejected by content check (code=${sub.code ?? "unknown"})`,
          submission: sub,
        };
      }

      if (this.config.waitForVerdict && (sub.status === "queued" || sub.status === "judging")) {
        const finalRes = await this.client.waitForSubmission(sub.id, {
          timeoutMs: 180_000,
          defaultIntervalMs: 5_000,
        });
        return {
          action: "submitted",
          marketAddress,
          submissionId: finalRes.data.id,
          status: finalRes.data.status,
          reason: `Judged with status=${finalRes.data.status}`,
          submission: finalRes.data,
        };
      }

      return {
        action: "submitted",
        marketAddress,
        submissionId: sub.id,
        status: sub.status,
        reason: `Accepted into queue (status=${sub.status}, requestId=${submitRes.meta.requestId ?? "n/a"})`,
        submission: sub,
      };
    } catch (err) {
      if (err instanceof TermsNotAcceptedError) {
        return {
          action: "error",
          marketAddress,
          reason: `Terms not accepted: version=${err.terms.version} (${err.terms.url})`,
        };
      }
      if (err instanceof EvidenceApiError) {
        return {
          action: "error",
          marketAddress,
          reason: `EvidenceApiError HTTP ${err.status} (${err.code}${err.limit ? `/${err.limit}` : ""}): ${err.message}`,
        };
      }
      return {
        action: "error",
        marketAddress,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
