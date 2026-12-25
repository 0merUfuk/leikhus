import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { expand, loadRegistry, resolveBin } from "./registry.ts";

export const GAME_HARNESS_DIMENSION_IDS = [
  "vision_design_decisions",
  "gameplay_mechanics",
  "content_levels_progression",
  "art_visual_identity",
  "asset_pipeline_provenance",
  "audio",
  "ui_ux_onboarding",
  "controls_input",
  "engine_build_tech",
  "performance_budgets",
  "qa_playtesting",
  "production_planning_ownership",
  "release_platform_store",
  "marketing_store_presence",
  "legal_rights_compliance",
  "accessibility_comfort",
  "analytics_telemetry_crash",
  "narrative_writing",
  "multiplayer_networking",
  "persistence_save",
  "economy_balance",
  "business_monetization",
  "live_ops_community",
  "localization",
  "online_services_security",
  "trust_safety_moderation",
] as const;

const GAME_HARNESS_DIMENSION_SET = new Set<string>(GAME_HARNESS_DIMENSION_IDS);
const SUBPROCESS_TIMEOUT_MS = 60_000;
const SUBPROCESS_MAX_BUFFER = 16 * 1024 * 1024;
const DEFAULT_PROFILE_NAME = "harness-profile.json";
const DEFAULT_SESSION = "leikhus-sync";
const REL_SNAPSHOT_PATH = ".leikhus/relienne-decisions.json";
const EVIDENCE_NOTE = "Synced locked/chosen owner decisions from Relienne";
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const SESSION_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface RelienneDecision {
  id: string;
  title: string;
  topic?: string;
  status: string; // "locked" | "chosen" | "candidate" | "superseded" | ...
  archived?: boolean;
  quote?: string;
  reason?: string;
  ownerSaid?: string;
  decision?: {
    at?: string;
    by?: string;
    role?: string;
    status?: string;
    ownerSaid?: string;
  };
  decidedOn?: string;
  page?: string;
  iteration?: string;
  rev?: number;
}

export interface RelienneNeed {
  id?: string;
  title: string;
  text?: string;
  askedBy?: string;
  page?: string;
  archived?: boolean;
  created?: string;
  rev?: number;
}

export interface RelienneBoard {
  decisions?: RelienneDecision[];
  needs?: RelienneNeed[];
  items?: Array<RelienneDecision & { type?: string }>;
}

export interface ProposedNeed {
  title: string;
  text?: string;
  dimension?: string;
  page?: string;
}

export interface SyncedDecisionRecord {
  id: string;
  title: string;
  topic: string;
  dimension: string | null;
  status: "locked" | "chosen";
  owner_said: string | null;
  quote: string | null;
  reason: string | null;
  decided_on: string | null;
  decided_by: string | null;
  page: string | null;
  iteration: string | null;
  rev: number | null;
}

export interface SyncOptions {
  boardPath: string;
  repoDir: string;
  profileName?: string;         // default: "harness-profile.json"
  write?: boolean;              // default: false (dry-run)
  proposeNeeds?: boolean;       // default: false
  postNeeds?: boolean;          // default: false (requires write === true to execute)
  needs?: ProposedNeed[];       // optional explicit Needs; if omitted with proposeNeeds, auto-derived from game-harness coverage
  session?: string;             // default: "leikhus-sync" (passed to canvas --as)
  canvasBin?: string;           // optional override for tests; defaults to resolved `canvas` binary
  harnessBin?: string[];        // optional override for tests; defaults to resolved `game-harness` binary
}

export interface SyncResult {
  dryRun: boolean;
  changed: boolean;
  boardSource: "gamecanvas" | "json";
  sourceBoard: string;
  snapshotPath: string;
  profilePath: string;
  snapshotChanged: boolean;
  profileChanged: boolean;
  exportedCount: number; // matches counts.exportedCount for backwards-compatible callers/tests
  counts: {
    totalDecisionsOnBoard: number;
    exportedCount: number;
    lockedCount: number;
    chosenCount: number;
    skippedCandidateOrOther: number;
    skippedMissingRationale: number;
    mappedDecisionCount: number;
    unmappedDecisionCount: number;
  };
  mappedDimensions: string[];
  unmappedTopics: string[];
  unmappedTopicDetails: Array<{ topic: string; count: number; decisionIds: string[] }>;
  invalidTopicMappings: Array<{ topic: string; dimension: string }>;
  warnings: string[];
  summary: string;
  needs?: {
    existingCount: number;
    proposedCount: number;
    toPost: ProposedNeed[];
    skippedDuplicates: Array<{
      proposal: ProposedNeed;
      duplicateOf: { id?: string; title: string; matchReason: string };
    }>;
    posted: Array<{ id?: string; title: string; askedBy?: string; status: "posted" | "dry_run" }>;
  };
}

interface CoverageDimension {
  id: string;
  name?: string;
  state?: string;
  human_judgment_required?: boolean;
  gaps?: string[];
  human_questions?: string[];
}

function nonEmptyTrimmed(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeInlineText(v: string): string {
  return v.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
}

function validateProfilePath(absRepo: string, profileName: string): string {
  if (typeof profileName !== "string" || profileName.trim().length === 0) {
    throw new Error("Invalid profile path: profileName must be a non-empty relative path");
  }
  if (CONTROL_CHARS_RE.test(profileName)) {
    throw new Error("Invalid profile path: control characters are not allowed");
  }
  if (isAbsolute(profileName) || profileName.startsWith("/") || profileName.startsWith("\\")) {
    throw new Error(`Invalid profile path: must be relative to repoDir (${profileName})`);
  }
  const segments = profileName.split(/[\\/]/);
  if (segments.some((s) => s === "..")) {
    throw new Error(`Invalid profile path: parent traversal ("..") is not allowed (${profileName})`);
  }
  const profilePath = resolve(absRepo, profileName);
  if (!profilePath.startsWith(absRepo + sep)) {
    throw new Error(`Invalid profile path: escapes repoDir (${profileName})`);
  }
  if (!existsSync(profilePath)) {
    throw new Error(`Leikhus profile not found: ${profilePath}`);
  }
  const realRepo = realpathSync(absRepo);
  const realProfile = realpathSync(profilePath);
  if (!realProfile.startsWith(realRepo + sep)) {
    throw new Error(`Invalid profile path: symlink escapes repoDir (${profileName})`);
  }
  return profilePath;
}

function validateSession(session: string): string {
  const trimmed = session.trim();
  if (!trimmed || trimmed.startsWith("-") || !SESSION_RE.test(trimmed)) {
    throw new Error(`Invalid session name "${session}": must match ^[A-Za-z0-9._-]{1,64}$ and not start with "-"`);
  }
  return trimmed;
}

function validateProposedNeed(raw: ProposedNeed): ProposedNeed {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid ProposedNeed: must be an object");
  }
  if (typeof raw.title !== "string" || CONTROL_CHARS_RE.test(raw.title)) {
    throw new Error("Invalid ProposedNeed title: must be a string without control characters");
  }
  const title = raw.title.trim();
  if (!title) {
    throw new Error("Invalid ProposedNeed title: must be non-empty");
  }
  if (title.startsWith("-")) {
    throw new Error(`Invalid ProposedNeed title "${title}": must not start with "-"`);
  }

  let text: string | undefined;
  if (raw.text !== undefined) {
    if (typeof raw.text !== "string" || CONTROL_CHARS_RE.test(raw.text)) {
      throw new Error(`Invalid ProposedNeed text for "${title}": must be a string without control characters`);
    }
    const t = raw.text.trim();
    if (t.startsWith("-")) {
      throw new Error(`Invalid ProposedNeed text for "${title}": must not start with "-"`);
    }
    if (t.length > 0) text = t;
  }

  let page: string | undefined;
  if (raw.page !== undefined) {
    if (typeof raw.page !== "string" || CONTROL_CHARS_RE.test(raw.page)) {
      throw new Error(`Invalid ProposedNeed page for "${title}": must be a string without control characters`);
    }
    const p = raw.page.trim();
    if (p.startsWith("-")) {
      throw new Error(`Invalid ProposedNeed page for "${title}": must not start with "-"`);
    }
    if (p.length > 0) page = p;
  }

  let dimension: string | undefined;
  if (raw.dimension !== undefined) {
    if (typeof raw.dimension !== "string" || CONTROL_CHARS_RE.test(raw.dimension)) {
      throw new Error(`Invalid ProposedNeed dimension for "${title}"`);
    }
    const d = raw.dimension.trim();
    if (d.length > 0) dimension = d;
  }

  return {
    title,
    ...(text !== undefined ? { text } : {}),
    ...(dimension !== undefined ? { dimension } : {}),
    ...(page !== undefined ? { page } : {}),
  };
}

function resolveCanvasCommand(override?: string): string[] {
  if (override && override.trim().length > 0) {
    return [override.trim()];
  }
  const regPath = join(import.meta.dir, "..", "registry", "tools.json");
  const reg = loadRegistry(regPath);
  const tool = reg.tools.find((t) => t.id === "relienne");
  const bin = tool ? resolveBin(tool) : null;
  if (!bin) {
    throw new Error("Relienne CLI (canvas) not found. Install Relienne or pass canvasBin.");
  }
  return bin;
}

function resolveHarnessCommand(override?: string[]): string[] {
  if (override && override.length > 0) {
    return override;
  }
  const regPath = join(import.meta.dir, "..", "registry", "tools.json");
  const reg = loadRegistry(regPath);
  const tool = reg.tools.find((t) => t.id === "game-harness");
  const bin = tool ? resolveBin(tool) : null;
  if (!bin) {
    throw new Error("game-harness CLI not found. Run scripts/setup.sh or pass harnessBin.");
  }
  return bin;
}

function runSubprocessJson<T>(cmd: string[], args: string[], label: string): T {
  const [exe, ...prefix] = cmd;
  let stdout: string;
  try {
    stdout = execFileSync(exe, [...prefix, ...args], {
      encoding: "utf8",
      timeout: SUBPROCESS_TIMEOUT_MS,
      maxBuffer: SUBPROCESS_MAX_BUFFER,
    });
  } catch (err) {
    const e = err as { message?: string; stdout?: string | Buffer; stderr?: string | Buffer };
    const detail = [e.stderr, e.stdout, e.message]
      .map((x) => (Buffer.isBuffer(x) ? x.toString("utf8") : x ?? ""))
      .find((x) => x.trim().length > 0) ?? "unknown error";
    throw new Error(`${label} failed: ${detail.trim()}`);
  }
  try {
    return JSON.parse(stdout) as T;
  } catch (err) {
    throw new Error(`${label} returned invalid JSON: ${(err as Error).message}`);
  }
}

function runCanvasFind<T>(canvasCmd: string[], absBoard: string, itemType: "decision" | "need"): T[] {
  const parseResponse = (limit: number) =>
    runSubprocessJson<{ items?: T[]; total?: number }>(
      canvasCmd,
      ["find", "--file", absBoard, "--type", itemType, "--limit", String(limit), "--json"],
      `canvas find (${itemType})`,
    );

  let res = parseResponse(1000);
  const items = Array.isArray(res.items) ? res.items : [];
  if (typeof res.total === "number" && res.total > items.length) {
    res = parseResponse(res.total);
    return Array.isArray(res.items) ? res.items : [];
  }
  return items;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) out[k] = canonicalize(v);
    return out;
  }
  return value;
}

function stripSyncedAt(obj: unknown): unknown {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
  const { synced_at: _ignored, ...rest } = obj as Record<string, unknown>;
  return rest;
}

export function normalizeNeedText(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function significantTokens(normalized: string): Set<string> {
  if (!normalized) return new Set();
  return new Set(normalized.split(" ").filter((t) => t.length >= 3));
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function findDuplicateNeed(
  proposal: ProposedNeed,
  existingList: Array<{ id?: string; title: string; text?: string }>,
): { id?: string; title: string; matchReason: string } | null {
  const normP = normalizeNeedText(proposal.title);
  const tokensP = significantTokens(normP);
  const normDim = proposal.dimension ? normalizeNeedText(proposal.dimension) : "";

  for (const existing of existingList) {
    const normE = normalizeNeedText(existing.title);
    if (normP && normP === normE) {
      return { id: existing.id, title: existing.title, matchReason: "exact normalized title" };
    }
    if (proposal.dimension) {
      const dimTag = `[dimension:${proposal.dimension}]`;
      if ((existing.text ?? "").includes(dimTag)) {
        return { id: existing.id, title: existing.title, matchReason: `dimension tag ${dimTag}` };
      }
      if (normDim && normE.includes(normDim)) {
        return { id: existing.id, title: existing.title, matchReason: `title mentions dimension ${proposal.dimension}` };
      }
    }
    const tokensE = significantTokens(normE);
    const jaccard = jaccardSimilarity(tokensP, tokensE);
    if (jaccard >= 0.75) {
      return { id: existing.id, title: existing.title, matchReason: `token similarity (${jaccard.toFixed(2)})` };
    }
    if (normP.length >= 12 && normE.length >= 12 && (normP.includes(normE) || normE.includes(normP))) {
      return { id: existing.id, title: existing.title, matchReason: "substring containment" };
    }
  }
  return null;
}

function deriveNeedsFromCoverage(
  harnessCmd: string[],
  absRepo: string,
  profileName: string,
): ProposedNeed[] {
  const realRepo = realpathSync(absRepo);
  const requestJson = JSON.stringify({ profile_path: profileName });
  const res = runSubprocessJson<{
    status?: string;
    data?: { dimensions?: CoverageDimension[] };
    diagnostics?: Array<{ code?: string; message?: string }>;
  }>(
    harnessCmd,
    ["coverage", "--workspace", realRepo, "--request", requestJson],
    "game-harness coverage",
  );

  if (res.status !== "ok" || !res.data || !Array.isArray(res.data.dimensions)) {
    const diag = res.diagnostics?.map((d) => d.message || d.code).filter(Boolean).join("; ") || "invalid coverage response";
    throw new Error(`game-harness coverage failed: ${diag}`);
  }

  const proposals: ProposedNeed[] = [];
  for (const dim of res.data.dimensions) {
    if (dim.human_judgment_required !== true) continue;
    if (
      dim.state === "review_claimed_current" ||
      dim.state === "declared_not_applicable" ||
      dim.state === "not_in_scope"
    ) {
      continue;
    }
    const name = sanitizeInlineText(dim.name || dim.id);
    const title = `Owner judgment needed: ${name} (${dim.id})`;
    const parts: string[] = [];
    if (dim.state) parts.push(`State: ${sanitizeInlineText(dim.state)}`);
    if (Array.isArray(dim.gaps) && dim.gaps.length > 0) {
      parts.push(`Gaps: ${dim.gaps.slice(0, 3).map(sanitizeInlineText).join("; ")}`);
    }
    if (Array.isArray(dim.human_questions) && dim.human_questions.length > 0) {
      parts.push(`Questions: ${dim.human_questions.slice(0, 2).map(sanitizeInlineText).join(" / ")}`);
    }
    parts.push(`[dimension:${dim.id}]`);
    const text = sanitizeInlineText(parts.join(" | "));
    proposals.push(validateProposedNeed({ title, text, dimension: dim.id }));
  }
  return proposals;
}

export function syncRelienneToLeikhus(options: SyncOptions): SyncResult;
export function syncRelienneToLeikhus(
  boardPath: string,
  repoDir: string,
  profileOrOptions?: string | Omit<SyncOptions, "boardPath" | "repoDir">,
): SyncResult;
export function syncRelienneToLeikhus(
  boardPathOrOptions: string | SyncOptions,
  repoDirArg?: string,
  profileOrOptions?: string | Omit<SyncOptions, "boardPath" | "repoDir">,
): SyncResult {
  const opts: SyncOptions =
    typeof boardPathOrOptions === "string"
      ? typeof profileOrOptions === "string"
        ? {
            boardPath: boardPathOrOptions,
            repoDir: repoDirArg ?? "",
            profileName: profileOrOptions,
          }
        : {
            boardPath: boardPathOrOptions,
            repoDir: repoDirArg ?? "",
            ...(profileOrOptions ?? {}),
          }
      : boardPathOrOptions;

  const write = opts.write === true;
  const proposeNeeds = opts.proposeNeeds === true;
  const postNeeds = opts.postNeeds === true;
  const profileName = opts.profileName === undefined ? DEFAULT_PROFILE_NAME : opts.profileName;
  const session = validateSession(opts.session ?? DEFAULT_SESSION);

  if (postNeeds && !write) {
    throw new Error("Posting Needs You items requires write mode (--write / write: true)");
  }

  const absBoard = resolve(expand(opts.boardPath));
  if (!existsSync(absBoard)) {
    throw new Error(`Relienne board not found: ${absBoard}`);
  }
  const absRepo = resolve(expand(opts.repoDir));
  if (!existsSync(absRepo) || !statSync(absRepo).isDirectory()) {
    throw new Error(`Game repository directory not found: ${absRepo}`);
  }
  const profilePath = validateProfilePath(absRepo, profileName);

  const boardStat = statSync(absBoard);
  const isGameCanvas = boardStat.isDirectory() || absBoard.endsWith(".gamecanvas");
  const boardSource: "gamecanvas" | "json" = isGameCanvas ? "gamecanvas" : "json";

  let canvasCmd: string[] | null = null;
  let rawBoardJson: RelienneBoard | null = null;
  let rawDecisions: RelienneDecision[] = [];
  let rawNeeds: RelienneNeed[] = [];

  if (boardSource === "gamecanvas") {
    canvasCmd = resolveCanvasCommand(opts.canvasBin);
    rawDecisions = runCanvasFind<RelienneDecision>(canvasCmd, absBoard, "decision");
    if (proposeNeeds || postNeeds) {
      rawNeeds = runCanvasFind<RelienneNeed>(canvasCmd, absBoard, "need");
    }
  } else {
    rawBoardJson = JSON.parse(readFileSync(absBoard, "utf8")) as RelienneBoard;
    if (Array.isArray(rawBoardJson.decisions)) {
      rawDecisions = rawBoardJson.decisions;
    } else if (Array.isArray(rawBoardJson.items)) {
      rawDecisions = rawBoardJson.items.filter((it) => !it.type || it.type === "decision");
    }
    if (proposeNeeds || postNeeds) {
      if (Array.isArray(rawBoardJson.needs)) {
        rawNeeds = rawBoardJson.needs;
      } else if (Array.isArray(rawBoardJson.items)) {
        rawNeeds = rawBoardJson.items.filter((it) => it.type === "need") as unknown as RelienneNeed[];
      }
    }
  }

  const existingProfileRaw = readFileSync(profilePath, "utf8");
  const profile = JSON.parse(existingProfileRaw) as Record<string, unknown>;
  const topicMap =
    profile.relienne_topic_map && typeof profile.relienne_topic_map === "object"
      ? (profile.relienne_topic_map as Record<string, string>)
      : {};

  let lockedCount = 0;
  let chosenCount = 0;
  let skippedCandidateOrOther = 0;
  let skippedMissingRationale = 0;
  let mappedDecisionCount = 0;
  let unmappedDecisionCount = 0;

  const mappedDimensionsSet = new Set<string>();
  const unmappedTopicMap = new Map<string, string[]>();
  const invalidTopicSet = new Set<string>();
  const invalidTopicMappings: Array<{ topic: string; dimension: string }> = [];
  const warnings: string[] = [];
  const exportedDecisions: SyncedDecisionRecord[] = [];

  for (const d of rawDecisions) {
    if (d.archived || (d.status !== "locked" && d.status !== "chosen")) {
      skippedCandidateOrOther++;
      continue;
    }
    const ownerSaid = nonEmptyTrimmed(d.decision?.ownerSaid) ?? nonEmptyTrimmed(d.ownerSaid);
    const quote = nonEmptyTrimmed(d.quote);
    const reason = nonEmptyTrimmed(d.reason);
    if (!ownerSaid && !quote && !reason) {
      skippedMissingRationale++;
      continue;
    }

    const status = d.status as "locked" | "chosen";
    if (status === "locked") lockedCount++;
    else chosenCount++;

    const topic = nonEmptyTrimmed(d.topic) ?? "(none)";
    const mappedDimRaw = typeof topicMap[topic] === "string" ? topicMap[topic].trim() : "";

    let dimension: string | null = null;
    if (mappedDimRaw) {
      if (GAME_HARNESS_DIMENSION_SET.has(mappedDimRaw)) {
        dimension = mappedDimRaw;
        mappedDimensionsSet.add(mappedDimRaw);
        mappedDecisionCount++;
      } else {
        unmappedDecisionCount++;
        const invalidKey = `${topic}\0${mappedDimRaw}`;
        if (!invalidTopicSet.has(invalidKey)) {
          invalidTopicSet.add(invalidKey);
          invalidTopicMappings.push({ topic, dimension: mappedDimRaw });
          warnings.push(`Invalid relienne_topic_map entry: topic "${topic}" maps to unknown dimension "${mappedDimRaw}"`);
        }
      }
    } else {
      unmappedDecisionCount++;
      const ids = unmappedTopicMap.get(topic) ?? [];
      ids.push(d.id);
      unmappedTopicMap.set(topic, ids);
    }

    exportedDecisions.push({
      id: d.id,
      title: d.title,
      topic,
      dimension,
      status,
      owner_said: ownerSaid,
      quote,
      reason,
      decided_on: nonEmptyTrimmed(d.decidedOn) ?? nonEmptyTrimmed(d.decision?.at),
      decided_by: nonEmptyTrimmed(d.decision?.by),
      page: nonEmptyTrimmed(d.page),
      iteration: nonEmptyTrimmed(d.iteration),
      rev: typeof d.rev === "number" ? d.rev : null,
    });
  }

  exportedDecisions.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const mappedDimensions = [...mappedDimensionsSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const unmappedTopicDetails = [...unmappedTopicMap.entries()]
    .map(([topic, decisionIds]) => ({
      topic,
      count: decisionIds.length,
      decisionIds: [...decisionIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    }))
    .sort((a, b) => b.count - a.count || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
  const unmappedTopics = unmappedTopicDetails.map((u) => u.topic);

  const exportedCount = exportedDecisions.length;
  const snapshotPath = join(absRepo, REL_SNAPSHOT_PATH);

  const snapshotBase = {
    schema: "leikhus.relienne-decisions.v1",
    source_board: absBoard,
    counts: {
      total_synced: exportedCount,
      locked: lockedCount,
      chosen: chosenCount,
      mapped: mappedDecisionCount,
      unmapped: unmappedDecisionCount,
    },
    mapped_dimensions: mappedDimensions,
    unmapped_topics: unmappedTopics,
    decisions: exportedDecisions,
  };

  let snapshotChanged = true;
  if (existsSync(snapshotPath)) {
    try {
      const existingSnapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown;
      const existingCanon = JSON.stringify(canonicalize(stripSyncedAt(existingSnapshot)));
      const nextCanon = JSON.stringify(canonicalize(snapshotBase));
      if (existingCanon === nextCanon) {
        snapshotChanged = false;
      }
    } catch {
      snapshotChanged = true;
    }
  }

  const structuredEvidence = {
    kind: "file",
    path: REL_SNAPSHOT_PATH,
    source: "automated",
    note: EVIDENCE_NOTE,
  };

  const updatedProfile = structuredClone(profile) as Record<string, unknown>;
  const dimsObj: Record<string, Record<string, unknown>> =
    updatedProfile.dimensions && typeof updatedProfile.dimensions === "object" && !Array.isArray(updatedProfile.dimensions)
      ? (updatedProfile.dimensions as Record<string, Record<string, unknown>>)
      : {};
  updatedProfile.dimensions = dimsObj;

  for (const dim of mappedDimensions) {
    const existingEntry = dimsObj[dim];
    if (!existingEntry || typeof existingEntry !== "object" || Array.isArray(existingEntry)) {
      dimsObj[dim] = {
        applies: true,
        decisions: [],
        evidence: [structuredEvidence],
      };
      continue;
    }
    if (existingEntry.applies === false) {
      warnings.push(`Dimension ${dim} is declared applies=false; skipped evidence link`);
      continue;
    }

    const currentEvidence = Array.isArray(existingEntry.evidence) ? [...existingEntry.evidence] : [];
    let hasStructured = false;
    const nextEvidence: unknown[] = [];

    for (const item of currentEvidence) {
      if (item === REL_SNAPSHOT_PATH) {
        if (!hasStructured) {
          nextEvidence.push({ ...structuredEvidence });
          hasStructured = true;
        }
      } else if (
        item &&
        typeof item === "object" &&
        (item as { kind?: unknown }).kind === "file" &&
        (item as { path?: unknown }).path === REL_SNAPSHOT_PATH
      ) {
        if (!hasStructured) {
          nextEvidence.push(item);
          hasStructured = true;
        }
      } else {
        nextEvidence.push(item);
      }
    }

    if (!hasStructured) {
      nextEvidence.push({ ...structuredEvidence });
    }
    existingEntry.evidence = nextEvidence;
  }

  const nextProfileRaw = JSON.stringify(updatedProfile, null, 2) + "\n";
  const profileChanged = existingProfileRaw !== nextProfileRaw;
  const changed = snapshotChanged || profileChanged;

  // Persist snapshot and profile BEFORE invoking game-harness coverage when write === true.
  if (write) {
    if (snapshotChanged) {
      mkdirSync(dirname(snapshotPath), { recursive: true });
      const snapshotPayload = {
        schema: snapshotBase.schema,
        synced_at: new Date().toISOString(),
        source_board: snapshotBase.source_board,
        counts: snapshotBase.counts,
        mapped_dimensions: snapshotBase.mapped_dimensions,
        unmapped_topics: snapshotBase.unmapped_topics,
        decisions: snapshotBase.decisions,
      };
      writeFileSync(snapshotPath, JSON.stringify(snapshotPayload, null, 2) + "\n", "utf8");
    }
    if (profileChanged) {
      writeFileSync(profilePath, nextProfileRaw, "utf8");
    }
  }

  let needsResult: SyncResult["needs"];
  if (proposeNeeds || postNeeds) {
    const activeExistingNeeds = rawNeeds
      .filter((n) => !n.archived)
      .map((n) => ({ id: n.id, title: n.title, text: n.text }));

    const incomingProposals: ProposedNeed[] =
      opts.needs !== undefined
        ? opts.needs.map(validateProposedNeed)
        : deriveNeedsFromCoverage(resolveHarnessCommand(opts.harnessBin), absRepo, profileName);

    const toPost: ProposedNeed[] = [];
    const skippedDuplicates: NonNullable<SyncResult["needs"]>["skippedDuplicates"] = [];
    const comparisonPool: Array<{ id?: string; title: string; text?: string }> = [...activeExistingNeeds];

    for (const proposal of incomingProposals) {
      const dup = findDuplicateNeed(proposal, comparisonPool);
      if (dup) {
        skippedDuplicates.push({ proposal, duplicateOf: dup });
      } else {
        toPost.push(proposal);
        comparisonPool.push({ title: proposal.title, text: proposal.text });
      }
    }

    const posted: NonNullable<SyncResult["needs"]>["posted"] = [];
    if (write && postNeeds && toPost.length > 0) {
      if (boardSource === "gamecanvas") {
        const cmd = canvasCmd ?? resolveCanvasCommand(opts.canvasBin);
        for (const p of toPost) {
          const argv = ["need", p.title];
          if (p.text) argv.push("--text", p.text);
          if (p.page) argv.push("--page", p.page);
          argv.push("--as", session, "--file", absBoard, "--json");
          const created = runSubprocessJson<{ item?: RelienneNeed }>(cmd, argv, "canvas need");
          posted.push({
            id: created.item?.id,
            title: p.title,
            askedBy: created.item?.askedBy ?? session,
            status: "posted",
          });
        }
      } else {
        const boardToWrite: RelienneBoard = rawBoardJson ? structuredClone(rawBoardJson) : {};
        const existingList = Array.isArray(boardToWrite.needs) ? [...boardToWrite.needs] : [];
        const now = new Date().toISOString();
        for (let i = 0; i < toPost.length; i++) {
          const p = toPost[i];
          const id = `need-${Date.now().toString(36)}-${i + 1}`;
          const newNeed: RelienneNeed & { type: string } = {
            id,
            type: "need",
            title: p.title,
            ...(p.text ? { text: p.text } : {}),
            ...(p.page ? { page: p.page } : {}),
            askedBy: session,
            created: now,
            rev: 1,
          };
          existingList.push(newNeed);
          posted.push({ id, title: p.title, askedBy: session, status: "posted" });
        }
        boardToWrite.needs = existingList;
        writeFileSync(absBoard, JSON.stringify(boardToWrite, null, 2) + "\n", "utf8");
      }
    }

    needsResult = {
      existingCount: activeExistingNeeds.length,
      proposedCount: incomingProposals.length,
      toPost,
      skippedDuplicates,
      posted,
    };
  }

  const summaryParts: string[] = [
    `${write ? "Synced" : "Dry-run"} ${exportedCount} decisions (${lockedCount} locked, ${chosenCount} chosen; skipped ${skippedCandidateOrOther} candidate/other, ${skippedMissingRationale} missing rationale).`,
    `Mapped dimensions (${mappedDimensions.length}): ${mappedDimensions.length ? mappedDimensions.join(", ") : "none"}.`,
    `Unmapped topics: ${
      unmappedTopicDetails.length
        ? unmappedTopicDetails.map((u) => `${u.topic} (${u.count})`).join(", ")
        : "none"
    }.`,
  ];
  if (invalidTopicMappings.length > 0) {
    summaryParts.push(
      `Invalid topic mappings: ${invalidTopicMappings.map((m) => `${m.topic} -> ${m.dimension}`).join(", ")}.`,
    );
  }
  if (needsResult) {
    summaryParts.push(
      `Needs: ${needsResult.proposedCount} proposed, ${needsResult.toPost.length} new, ${needsResult.skippedDuplicates.length} duplicate(s) skipped, ${needsResult.posted.length} posted.`,
    );
  }

  return {
    dryRun: !write,
    changed,
    boardSource,
    sourceBoard: absBoard,
    snapshotPath,
    profilePath,
    snapshotChanged,
    profileChanged,
    exportedCount,
    counts: {
      totalDecisionsOnBoard: rawDecisions.length,
      exportedCount,
      lockedCount,
      chosenCount,
      skippedCandidateOrOther,
      skippedMissingRationale,
      mappedDecisionCount,
      unmappedDecisionCount,
    },
    mappedDimensions,
    unmappedTopics,
    unmappedTopicDetails,
    invalidTopicMappings,
    warnings,
    summary: summaryParts.join(" "),
    ...(needsResult !== undefined ? { needs: needsResult } : {}),
  };
}
