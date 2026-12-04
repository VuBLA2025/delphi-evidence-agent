import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";

export interface FeedbackPayload {
  wallet: string;
  area: string;
  topic: string;
  title: string;
  text: string;
}

export interface FeedbackRunResult {
  total: number;
  skippedDuplicates: number;
  submittedCount: number;
  errors: string[];
  payloads: FeedbackPayload[];
}

const DEFAULT_FEEDBACK_ENDPOINT = "https://feedback.delphi.fyi/v1/feedback";
const DEFAULT_ME_ENDPOINT = "https://api.delphi.fyi/me";

export function parseFeedbackPayloads(markdown: string): FeedbackPayload[] {
  const payloads: FeedbackPayload[] = [];
  const sectionIdx = markdown.search(/^##\s+Ready-to-Submit\b/im);
  const scope = sectionIdx >= 0 ? markdown.slice(sectionIdx) : markdown;
  const blocks = [...scope.matchAll(/```json\s*([\s\S]*?)```/gi)];

  for (const match of blocks) {
    const raw = (match[1] ?? "").trim();
    if (!raw) continue;
    const parsed = JSON.parse(raw) as Partial<FeedbackPayload>;
    if (
      typeof parsed.wallet !== "string" ||
      typeof parsed.area !== "string" ||
      !parsed.area.trim() ||
      typeof parsed.topic !== "string" ||
      !parsed.topic.trim() ||
      typeof parsed.title !== "string" ||
      !parsed.title.trim() ||
      typeof parsed.text !== "string" ||
      !parsed.text.trim()
    ) {
      throw new Error("Invalid feedback JSON block: missing required fields");
    }
    payloads.push({
      wallet: parsed.wallet.trim(),
      area: parsed.area.trim(),
      topic: parsed.topic.trim(),
      title: parsed.title.trim(),
      text: parsed.text.trim(),
    });
  }

  if (payloads.length === 0) {
    throw new Error("No ```json feedback payloads found in markdown report");
  }
  return payloads;
}

export interface FeedbackRunOptions {
  reportPath?: string;
  argv?: string[];
  fetchFn?: typeof fetch;
  feedbackUrl?: string;
  meUrl?: string;
}

async function resolveFeedbackWallet(
  configuredWallet: string | undefined,
  apiKey: string,
  agentId: string,
  userAgent: string,
  meUrl: string,
  fetchFn: typeof fetch,
): Promise<string> {
  if (configuredWallet && /^0x[0-9a-fA-F]{40}$/.test(configuredWallet)) {
    return configuredWallet;
  }

  const res = await fetchFn(meUrl, {
    headers: {
      "x-api-key": apiKey,
      "X-Agent-Id": agentId,
      "User-Agent": userAgent,
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(
      `Could not resolve Issued-to wallet from ${meUrl} (HTTP ${res.status}); set DELPHI_FEEDBACK_WALLET in .env`,
    );
  }
  const data = (await res.json()) as { wallet?: string };
  if (!data.wallet || !/^0x[0-9a-fA-F]{40}$/.test(data.wallet)) {
    throw new Error(`Invalid wallet returned by ${meUrl}: ${String(data.wallet)}`);
  }
  return data.wallet;
}

export async function runFeedbackSubmission(
  opts: FeedbackRunOptions = {},
): Promise<FeedbackRunResult> {
  const argv = opts.argv ?? process.argv.slice(2);
  const fetchFn = opts.fetchFn ?? fetch;
  const config = loadConfig(argv);
  const reportPath =
    opts.reportPath ?? path.resolve(process.cwd(), "FEEDBACK_REPORT_250USDC.md");
  const feedbackUrl = opts.feedbackUrl ?? DEFAULT_FEEDBACK_ENDPOINT;
  const meUrl = opts.meUrl ?? DEFAULT_ME_ENDPOINT;

  const markdown = fs.readFileSync(reportPath, "utf8");
  const parsed = parseFeedbackPayloads(markdown);

  if (config.dryRun) {
    const walletLabel = config.feedbackWallet ?? "<ISSUED_TO_WALLET>";
    const preview = parsed.map((p) => ({ ...p, wallet: walletLabel }));
    console.log(
      `[delphi-feedback] Mode: DRY-RUN ($0, zero API requests). Parsed ${preview.length} feedback payloads:`,
    );
    for (let i = 0; i < preview.length; i += 1) {
      const p = preview[i]!;
      console.log(
        `  #${i + 1} [area=${p.area}] wallet=${p.wallet} | ${p.title} (${p.text.length} chars)`,
      );
    }
    return {
      total: preview.length,
      skippedDuplicates: 0,
      submittedCount: 0,
      errors: [],
      payloads: preview,
    };
  }

  if (!config.apiKey) {
    throw new Error(
      "DELPHI_API_ACCESS_KEY is required in live mode (run with --dry-run to preview payloads).",
    );
  }

  const wallet = await resolveFeedbackWallet(
    config.feedbackWallet,
    config.apiKey,
    config.agentId,
    config.userAgent,
    meUrl,
    fetchFn,
  );

  // Check already-submitted feedback entries via x-api-key (feedback API rejects Bearer)
  const existingTitles = new Set<string>();
  const mineRes = await fetchFn(`${feedbackUrl}?mine=1`, {
    headers: {
      "x-api-key": config.apiKey,
      "X-Agent-Id": config.agentId,
      "User-Agent": config.userAgent,
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (mineRes.ok) {
    const mineData = (await mineRes.json()) as {
      items?: Array<{ title?: string }>;
    } | Array<{ title?: string }>;
    const list = Array.isArray(mineData) ? mineData : (mineData.items ?? []);
    for (const item of list) {
      if (item.title) existingTitles.add(item.title.trim().toLowerCase());
    }
  }

  let skippedDuplicates = 0;
  let submittedCount = 0;
  const errors: string[] = [];
  const finalPayloads = parsed.map((p) => ({ ...p, wallet }));

  for (const entry of finalPayloads) {
    if (existingTitles.has(entry.title.trim().toLowerCase())) {
      console.log(`[delphi-feedback] skipped_duplicate | ${entry.title}`);
      skippedDuplicates += 1;
      continue;
    }

    const postRes = await fetchFn(feedbackUrl, {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey,
        "Content-Type": "application/json",
        "X-Agent-Id": config.agentId,
        "User-Agent": config.userAgent,
      },
      body: JSON.stringify(entry),
      signal: AbortSignal.timeout(10_000),
    });
    const bodyText = await postRes.text();
    if (!postRes.ok) {
      const msg = `HTTP ${postRes.status} for [${entry.area}]: ${bodyText.slice(0, 300)}`;
      console.error(`[delphi-feedback] error | ${msg}`);
      errors.push(msg);
      continue;
    }
    submittedCount += 1;
    console.log(`[delphi-feedback] submitted | [${entry.area}] ${entry.title} -> HTTP ${postRes.status}`);
  }

  return {
    total: finalPayloads.length,
    skippedDuplicates,
    submittedCount,
    errors,
    payloads: finalPayloads,
  };
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("submit-feedback.ts") ||
    process.argv[1].endsWith("submit-feedback.js"));

if (isDirectExecution) {
  runFeedbackSubmission().catch((err) => {
    console.error(
      `[delphi-feedback] Fatal: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  });
}
