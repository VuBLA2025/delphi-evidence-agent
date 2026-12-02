import type {
  EntryState,
  EvidenceLimits,
  SubmitEvidenceParams,
} from "@gensyn-ai/gensyn-delphi-sdk";

export interface CompetitionMarket {
  address: `0x${string}`;
  question: string;
  delphiUrl: string;
  category: string;
  categoryLabel?: string;
  marketTier?: string;
  wave?: number;
  status: string;
  odds: {
    yes: number;
    no: number;
  };
  closesAt: string;
  evidenceCutoffAt: string;
  pots: {
    judgement: string;
    settlement: string;
  };
  evidenceOpen: boolean;
  potsRemaining: {
    judgement: string;
    settlement: string;
  };
  listedAt: string | null;
  resolutionCriteria: string;
  dataSources: string[];
  settled: {
    outcome: string;
    submissions: number;
    accepted: number;
    judgementPaid: string;
    settlementPaid: string;
  } | null;
}

/**
 * Runtime schema returned by live GET /v1/limits and GET /v1/markets/{market}/entry-state
 * per https://delphi.fyi/v1/openapi.json.
 * Note: @gensyn-ai/gensyn-delphi-sdk@2.6.1 omits `standing` from EvidenceLimits & EntryState.
 */
export type AccountTier =
  | "blocked"
  | "restricted"
  | "standard"
  | "trusted"
  | "expert"
  | "oracle";

export type RestrictedReason =
  | "low_yield"
  | "negative_reputation"
  | "thresholds_changed";

export interface AccountStanding {
  tier: AccountTier;
  submissionsPerMarket: number;
  restrictedReasons: RestrictedReason[];
  yield: {
    judgedPairs: number;
    windowPairs: number;
    minPairs: number;
    value: number;
    floor: number;
  };
  reputation: {
    settledPairs: number;
    minSettled: number;
    value: number;
    floor: number;
  };
  strikes: {
    inWindow: number;
    windowSeconds: number;
    blockAt: number;
  };
}

export type EvidenceLimitsWithStanding = EvidenceLimits & {
  standing?: AccountStanding;
};

export type EntryStateWithStanding = EntryState & {
  standing?: AccountStanding;
  requestId?: string;
};

export interface FeedSource {
  id: string;
  name: string;
  url: string;
  region: "global" | "asia" | "europe" | "tech" | "dynamic";
  categories: string[];
}

export interface FeedItem {
  id: string;
  feedId: string;
  feedName: string;
  region: FeedSource["region"];
  title: string;
  summary: string;
  link: string;
  canonicalUrl: string;
  publishedAt: string | null;
  publishedMs: number | null;
}

export interface ScoreBreakdown {
  entityOverlap: number;
  domainMatch: number;
  recencyBonus: number;
  marketValueBonus: number;
  matchedTerms: string[];
  matchedDomains: string[];
}

export interface EvidenceCandidate {
  market: CompetitionMarket;
  item: FeedItem;
  score: number;
  breakdown: ScoreBreakdown;
  dedupeKey: string;
  payload: SubmitEvidenceParams & { marketAddress: `0x${string}` };
}

export interface DedupeRecord {
  key: string;
  marketAddress: string;
  canonicalUrl: string;
  headlineHash: string;
  title: string;
  idempotencyKey: string;
  submissionId?: string;
  status: "submitted" | "rejected" | "failed";
  recordedAt: string;
}

export interface DedupeStoreData {
  version: 1;
  updatedAt: string;
  records: Record<string, DedupeRecord>;
}

export interface AgentConfig {
  apiKey: string;
  privateKey?: `0x${string}`;
  feedbackWallet?: string;
  agentId: string;
  agentHarness: string;
  agentModel: string;
  userAgent: string;
  evidenceBaseUrl: string;
  marketsUrl: string;
  acceptTermsVersion?: string;
  maxSubmissionsPerRun: number;
  minScore: number;
  minYesOdds: number;
  maxYesOdds: number;
  pollIntervalMs: number;
  waitForVerdict: boolean;
  dataDir: string;
  dryRun: boolean;
  checkKeyOnly: boolean;
  loop: boolean;
}
