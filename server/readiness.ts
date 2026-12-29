/**
 * Shared readiness, empty-result classification, top-5 gap summarization,
 * and workspace task-evidence lookup for Leikhus CLI + MCP.
 *
 * Strictly read-only: never writes files and never claims anything is approved.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { expand, loadRegistry, resolveBin, type Tool } from "./registry.ts";

export type PartState = "ready" | "not_ready" | "optional_missing";
export type EmptyReason = "no_match" | "no_data" | "not_connected";

export interface ReadinessPart {
  status: PartState;
  reason: string;
  nextStep: string | null;
  details?: Record<string, unknown>;
}

export interface ReadinessReport {
  overall: "ready" | "partial" | "not_ready";
  workspace: string | null;
  parts: {
    workspace: ReadinessPart;
    game_context: ReadinessPart;
    game_harness: ReadinessPart;
    gisbrain: ReadinessPart;
    relienne: ReadinessPart;
  };
}

export interface GapItem {
  id: string;
  name: string;
  state: string;
  human_judgment_required: boolean;
  gaps: string[];
  evidence: unknown[];
  human_questions?: string[];
}

export interface LocalEvidenceHit {
  source: "workspace_doc" | "relienne_decision" | "relienne_board" | "gis_pattern" | "gis_principle";
  ref: string;
  excerpt: string;
  status?: string;
}

export interface DecisionConflict {
  decision_id: string;
  decision_status: string;
  decision_title: string;
  decided_on: string | null;
  owner_said: string | null;
  doc_ref: string;
  doc_excerpt: string;
  reason: string;
}

export interface RelienneBoardStatus {
  board: string;
  synced_at: string | null;
  board_stale: boolean | null;
  decisions_synced_at: string | null;
  waiting_decisions: number | null;
  pending_pictures: number | null;
  pending_models: number | null;
  pending_rounds: number | null;
  open_needs: number | null;
  stale_needs: number | null;
  stale_days: number;
  error?: string;
}

export interface TaskGapSummary {
  task: string;
  keywords: string[];
  matched_dimensions: string[];
  top_gaps: Array<{
    gap: string;
    evidence: string[];
    source: string;
  }>;
  decision_conflicts: DecisionConflict[];
  evidence_hits: LocalEvidenceHit[];
  total_evidence_hits: number;
  note: string;
}

const MAX_GAPS = 5;
const SUBPROC_TIMEOUT_MS = 15_000;
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "Library",
  "Logs",
  "Temp",
  "Obj",
  "Builds",
  "Captures",
  ".tools",
  ".workspaces",
  ".test-workspaces",
  "worktrees",
]);

// Core player-facing areas rise above secondary/ops areas when picking at most 5 gaps.
const DIMENSION_PRIORITY: string[] = [
  "gameplay_mechanics",
  "art_visual_identity",
  "audio",
  "ui_ux_onboarding",
  "controls_input",
  "qa_playtesting",
  "content_levels_progression",
  "vision_design_decisions",
  "performance_budgets",
  "engine_build_tech",
  "asset_pipeline_provenance",
  "accessibility_comfort",
  "production_planning_ownership",
  "persistence_save",
  "economy_balance",
  "multiplayer_networking",
  "release_platform_store",
  "marketing_store_presence",
  "legal_rights_compliance",
  "analytics_telemetry_crash",
  "narrative_writing",
  "business_monetization",
  "live_ops_community",
  "localization",
  "online_services_security",
  "trust_safety_moderation",
];

// Domain synonyms so task queries like "snow cleaning" map onto relevant Harness dimensions
// even when upstream dimensions.json triggers don't include those nouns.
const TASK_DIMENSION_HINTS: Array<{ keywords: string[]; dimensions: string[] }> = [
  {
    keywords: ["snow", "ice", "winter", "frost", "weather", "rain", "wind", "storm", "fog", "haze", "lighting", "steam", "melt", "ledge"],
    dimensions: ["art_visual_identity", "gameplay_mechanics", "performance_budgets", "qa_playtesting", "audio"],
  },
  {
    keywords: ["clean", "wash", "scrub", "squeegee", "washer", "spray", "cloth", "brush", "foam", "suds", "dirt", "grime", "heat", "heater", "water", "residue"],
    dimensions: ["gameplay_mechanics", "controls_input", "audio", "art_visual_identity", "qa_playtesting"],
  },
  {
    keywords: ["glass", "reflection", "shader", "mirror", "window", "pane", "tower", "city", "car", "cars", "tree", "trees", "park", "people"],
    dimensions: ["art_visual_identity", "performance_budgets", "asset_pipeline_provenance"],
  },
  {
    keywords: ["sound", "sfx", "audio", "music", "foley", "mix", "volume"],
    dimensions: ["audio", "qa_playtesting"],
  },
  {
    keywords: ["hud", "ui", "menu", "prompt", "onboarding", "tutorial", "label", "tooltip"],
    dimensions: ["ui_ux_onboarding", "accessibility_comfort"],
  },
];

const STOP_WORDS = new Set([
  "what", "is", "are", "was", "were", "still", "missing", "for", "the", "a", "an", "of", "to",
  "in", "on", "at", "by", "and", "or", "with", "from", "our", "this", "that", "game", "how",
  "about", "we", "need", "left", "todo", "do", "does", "can", "will", "should", "have", "has",
  "not", "yet", "any", "all",
]);

function safeExecJson(cmd: string[], args: string[], env?: Record<string, string>): { ok: boolean; data: any; raw: string } {
  try {
    const out = execFileSync(cmd[0], [...cmd.slice(1), ...args], {
      encoding: "utf8",
      timeout: SUBPROC_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: "1", TERM: "dumb", CI: "1", ...(env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      return { ok: true, data: JSON.parse(out), raw: out };
    } catch {
      return { ok: true, data: null, raw: out };
    }
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdout = Buffer.isBuffer(e.stdout) ? e.stdout.toString("utf8") : (e.stdout ?? "");
    const stderr = Buffer.isBuffer(e.stderr) ? e.stderr.toString("utf8") : (e.stderr ?? "");
    const raw = (stdout || stderr || e.message || "").trim();
    try {
      return { ok: false, data: JSON.parse(stdout), raw };
    } catch {
      return { ok: false, data: null, raw };
    }
  }
}

export function findMatchingBoard(workspace: string | null, boardDirs: string[]): string | null {
  const candidates: Array<{ path: string; name: string }> = [];
  for (const dir of boardDirs) {
    const abs = resolve(expand(dir));
    if (!existsSync(abs)) continue;
    try {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (entry.name.endsWith(".gamecanvas") && (entry.isDirectory() || entry.isFile())) {
          candidates.push({ path: join(abs, entry.name), name: entry.name.replace(/\.gamecanvas$/, "") });
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  }
  if (!candidates.length) return null;
  if (!workspace) return candidates[0].path;
  const slug = basename(resolve(workspace)).toLowerCase().replace(/[^a-z0-9]+/g, "");
  const exact = candidates.find((c) => c.name.toLowerCase().replace(/[^a-z0-9]+/g, "") === slug);
  if (exact) return exact.path;
  const partial = candidates.find((c) => {
    const norm = c.name.toLowerCase().replace(/[^a-z0-9]+/g, "");
    return norm && slug && (norm.includes(slug) || slug.includes(norm));
  });
  return partial ? partial.path : candidates[0].path;
}

export function findGisStats(
  gisBin: string[] | null,
  toolEnv: Record<string, string>,
): { state: "ok" | "empty" | "not_connected"; stats: any; reason: string } {
  if (!gisBin) {
    return { state: "not_connected", stats: null, reason: "gisbrain binary not installed" };
  }
  const dbPath = toolEnv.GIS_DB_PATH || join(homedir(), ".config", "leikhus", "gis", "gisbrain.db");
  if (!existsSync(dbPath)) {
    return { state: "not_connected", stats: null, reason: `database missing at ${dbPath}` };
  }
  const res = safeExecJson(gisBin, ["stats"], toolEnv);
  if (!res.ok || !res.data) {
    return {
      state: "not_connected",
      stats: null,
      reason: res.raw.slice(0, 160) || "gisbrain database is not initialized",
    };
  }
  const ae = res.data.active_generation_entities ?? {};
  const totalActive = Object.values(ae).reduce<number>((sum, n) => sum + (typeof n === "number" ? n : 0), 0);
  const games = typeof res.data.games === "number" ? res.data.games : 0;
  if (totalActive === 0 && games === 0) {
    return { state: "empty", stats: res.data, reason: "database is initialized but empty (0 active entities)" };
  }
  return { state: "ok", stats: res.data, reason: `${games} games, ${ae.patterns ?? 0} patterns, ${ae.design_principles ?? 0} principles, ${ae.mechanic_emotion_mappings ?? 0} mappings` };
}

export function checkReadiness(opts: {
  registryPath: string;
  workspace: string | null;
  roots: string[];
  toolEnv: Record<string, string>;
  profileName?: string;
}): ReadinessReport {
  const reg = loadRegistry(opts.registryPath);
  const byId = new Map<string, Tool>(reg.tools.map((t) => [t.id, t]));
  const profileName = opts.profileName ?? "harness-profile.json";
  const ws = opts.workspace ? resolve(expand(opts.workspace)) : null;

  const isInRoots = (p: string) =>
    opts.roots.map((r) => resolve(expand(r))).some((r) => p === r || p.startsWith(r + sep));

  // 1. workspace
  let wsPart: ReadinessPart;
  if (!ws) {
    wsPart = {
      status: "not_ready",
      reason: "No workspace selected (LEIKHUS_WORKSPACE is unset).",
      nextStep: "Pass workspace or run: bun run setup:game <game-folder> --write",
    };
  } else if (!existsSync(ws) || !statSync(ws).isDirectory()) {
    wsPart = {
      status: "not_ready",
      reason: `Workspace directory does not exist: ${ws}`,
      nextStep: "Point LEIKHUS_WORKSPACE to a real game folder inside allowed roots.",
    };
  } else if (!isInRoots(ws)) {
    wsPart = {
      status: "not_ready",
      reason: `Workspace is outside allowed roots: ${ws}`,
      nextStep: `Move workspace inside ${opts.roots.join(", ")} or set LEIKHUS_ROOTS.`,
    };
  } else {
    wsPart = {
      status: "ready",
      reason: `Active workspace found: ${ws}`,
      nextStep: null,
    };
  }

  // 2. game_context
  const gcTool = byId.get("game-context");
  const gcBin = gcTool ? resolveBin(gcTool) : null;
  let gcPart: ReadinessPart;
  if (!gcBin) {
    gcPart = {
      status: "not_ready",
      reason: "game-context CLI is not installed.",
      nextStep: "Run `bun run setup` (or scripts/mcp-launch.sh) to install Python tools.",
    };
  } else if (wsPart.status !== "ready" || !ws) {
    gcPart = {
      status: "not_ready",
      reason: "CLI installed, but no valid workspace is selected to inspect.",
      nextStep: "Set LEIKHUS_WORKSPACE to a game repo and run `bun run setup:game <workspace> --write`.",
    };
  } else {
    const pr = safeExecJson(gcBin, ["project", "--workspace-root", ws], opts.toolEnv);
    const data = pr.data?.data;
    if (pr.ok && data?.configured === true) {
      const gisStatus = data.gis?.status ?? "unavailable";
      const gisReason = data.gis?.reason ?? null;
      const games = Array.isArray(data.available_games) ? data.available_games.length : 0;
      const note =
        gisStatus === "unavailable"
          ? `Configured (${games} game(s)), but GIS link is unavailable (${gisReason ?? "not_configured"}).`
          : `Configured (${games} game(s)), GIS link: ${gisStatus}.`;
      gcPart = {
        status: "ready",
        reason: note,
        nextStep:
          gisStatus === "unavailable"
            ? "Optional: link sealed GIS snapshot with `bun run setup:game " + ws + " --write --link-gis`"
            : null,
        details: { configured: true, games, gis: data.gis ?? null },
      };
    } else {
      const hasGameChild = existsSync(join(ws, "generation-profile.json"));
      const nextStep = hasGameChild
        ? `This folder is a game subfolder; run \`bun run setup:game ${resolve(ws, "../..")} --write\` to configure tooling-workspace.json at the parent workspace root.`
        : `Run \`bun run setup:game ${ws} --write\` (requires games/<slug>/generation-profile.json).`;
      gcPart = {
        status: "not_ready",
        reason: "Not configured for this workspace (configured: false — missing tooling-workspace.json).",
        nextStep,
        details: { configured: false, issues: data?.issues ?? [] },
      };
    }
  }

  // 3. game_harness
  const ghTool = byId.get("game-harness");
  const ghBin = ghTool ? resolveBin(ghTool) : null;
  let ghPart: ReadinessPart;
  if (!ghBin) {
    ghPart = {
      status: "not_ready",
      reason: "game-harness CLI is not installed.",
      nextStep: "Run `bun run setup` (or scripts/mcp-launch.sh) to install Python tools.",
    };
  } else if (wsPart.status !== "ready" || !ws) {
    ghPart = {
      status: "not_ready",
      reason: "CLI installed, but no valid workspace is selected.",
      nextStep: "Set LEIKHUS_WORKSPACE and run `bun run setup:game <workspace> --write`.",
    };
  } else {
    const profilePath = join(ws, profileName);
    if (!existsSync(profilePath)) {
      ghPart = {
        status: "not_ready",
        reason: `Missing ${profileName} in ${ws}.`,
        nextStep: `Run \`bun run setup:game ${ws} --write\` to build a draft profile from your existing documents.`,
      };
    } else {
      const cov = safeExecJson(
        ghBin,
        ["coverage", "--workspace", ws, "--request", JSON.stringify({ profile_path: profileName })],
        opts.toolEnv,
      );
      if (!cov.ok || cov.data?.status !== "ok") {
        const diag = cov.data?.diagnostics?.[0]?.code ?? "invalid_profile";
        ghPart = {
          status: "not_ready",
          reason: `Profile check failed (${diag}).`,
          nextStep: `Run \`bun run setup:game ${ws} --write\` to repair or rebuild ${profileName}.`,
        };
      } else {
        const dims = (cov.data.data?.dimensions ?? []) as Array<{ state?: string }>;
        const active = dims.filter((d) => d.state !== "declared_not_applicable" && d.state !== "not_in_scope");
        const withEvidence = active.filter(
          (d) =>
            d.state === "evidence_present" ||
            d.state === "partial_evidence" ||
            d.state === "review_claimed_current" ||
            d.state === "review_claimed_stale",
        );
        if (withEvidence.length === 0) {
          ghPart = {
            status: "not_ready",
            reason: `${profileName} exists, but 0/${active.length} active areas have evidence (empty skeleton).`,
            nextStep: `Run \`bun run setup:game ${ws} --write\` to populate draft evidence links from existing docs.`,
            details: { activeDimensions: active.length, withEvidence: 0, counts: cov.data.data?.counts ?? {} },
          };
        } else {
          ghPart = {
            status: "ready",
            reason: `${withEvidence.length}/${active.length} active areas have linked evidence in ${profileName}.`,
            nextStep: null,
            details: { activeDimensions: active.length, withEvidence: withEvidence.length, counts: cov.data.data?.counts ?? {} },
          };
        }
      }
    }
  }

  // 4. gisbrain
  const gisTool = byId.get("gisbrain");
  const gisBin = gisTool ? resolveBin(gisTool) : null;
  const gisInfo = findGisStats(gisBin, opts.toolEnv);
  let gisPart: ReadinessPart;
  if (gisInfo.state === "ok") {
    gisPart = {
      status: "ready",
      reason: gisInfo.reason,
      nextStep: null,
      details: {
        games: gisInfo.stats?.games ?? 0,
        active_generation_entities: gisInfo.stats?.active_generation_entities ?? {},
      },
    };
  } else if (gisInfo.state === "empty") {
    const guessedCorpus = ws ? discoverDossierPath(ws) : null;
    gisPart = {
      status: "not_ready",
      reason: "Pattern library database exists, but has 0 games and 0 patterns (no_data).",
      nextStep: guessedCorpus
        ? `Run \`bun run seed:gis ${guessedCorpus}\` (or \`bun run setup:game ${ws} --write\`).`
        : "Run `bun run seed:gis <path-to-research-reference-dna>` to import local Markdown dossiers.",
      details: { games: 0, active_generation_entities: gisInfo.stats?.active_generation_entities ?? {} },
    };
  } else {
    gisPart = {
      status: "not_ready",
      reason: `Pattern library not connected (${gisInfo.reason}).`,
      nextStep: "Run `gisbrain init && bun run seed:gis <path-to-research-reference-dna>`.",
    };
  }

  // 5. relienne
  const relTool = byId.get("relienne");
  const relBin = relTool ? resolveBin(relTool) : null;
  let relPart: ReadinessPart;
  if (!relBin) {
    relPart = {
      status: "optional_missing",
      reason: "Relienne CLI (canvas) is not installed (optional).",
      nextStep: "Install Relienne if you want visual .gamecanvas board checks and decision sync.",
    };
  } else {
    const boardDirs = opts.roots.filter((r) => /relienne|game canvas/i.test(r));
    const board = findMatchingBoard(ws, boardDirs.length ? boardDirs : ["~/Documents/Relienne", "~/Documents/Game Canvas"]);
    const snapshotExists = ws ? existsSync(join(ws, ".leikhus", "relienne-decisions.json")) : false;
    if (!board) {
      relPart = {
        status: "not_ready",
        reason: "Relienne CLI installed, but no .gamecanvas board was found in allowed roots.",
        nextStep: "Add your board under ~/Documents/Relienne or pass LEIKHUS_ROOTS.",
      };
    } else if (!snapshotExists && wsPart.status === "ready" && ws) {
      relPart = {
        status: "not_ready",
        reason: `Board found (${basename(board)}), but decisions have not been synced into .leikhus/relienne-decisions.json yet.`,
        nextStep: `Run \`bun scripts/sync-relienne.ts "${board}" "${ws}" --write\` (or use relienne_sync).`,
        details: { board },
      };
    } else {
      relPart = {
        status: "ready",
        reason: snapshotExists
          ? `Board found (${basename(board)}) and decisions synced.`
          : `Board found (${basename(board)}).`,
        nextStep: null,
        details: { board, synced: snapshotExists },
      };
    }
  }

  const requiredParts = [wsPart, gcPart, ghPart, gisPart];
  const readyCount = requiredParts.filter((p) => p.status === "ready").length;
  const overall: ReadinessReport["overall"] =
    readyCount === requiredParts.length ? "ready" : readyCount === 0 ? "not_ready" : "partial";

  return {
    overall,
    workspace: ws,
    parts: {
      workspace: wsPart,
      game_context: gcPart,
      game_harness: ghPart,
      gisbrain: gisPart,
      relienne: relPart,
    },
  };
}

export function discoverDossierPath(workspace: string): string | null {
  const candidates = [
    join(workspace, "research", "reference-dna"),
    join(workspace, "games"),
  ];
  if (existsSync(candidates[0]) && statSync(candidates[0]).isDirectory()) {
    return candidates[0];
  }
  if (existsSync(candidates[1]) && statSync(candidates[1]).isDirectory()) {
    try {
      for (const entry of readdirSync(candidates[1], { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const p = join(candidates[1], entry.name, "research", "reference-dna");
        if (existsSync(p) && statSync(p).isDirectory()) return p;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function prioritizeTopGaps(dimensions: any[], limit = MAX_GAPS): {
  top_gaps: GapItem[];
  total_gaps: number;
  omitted_gap_count: number;
} {
  const gappy = dimensions.filter(
    (d) =>
      d &&
      d.state !== "declared_not_applicable" &&
      d.state !== "not_in_scope" &&
      d.state !== "review_claimed_current" &&
      ((Array.isArray(d.gaps) && d.gaps.length > 0) ||
        d.state === "no_evidence" ||
        d.state === "partial_evidence" ||
        d.state === "unprofiled" ||
        d.state === "review_claimed_stale" ||
        d.human_judgment_required === true),
  );

  const stateRank = (s: string) => {
    if (s === "partial_evidence" || s === "review_claimed_stale") return 0; // concrete broken/stale evidence first
    if (s === "no_evidence" || s === "unprofiled") return 1;
    if (s === "evidence_present") return 2; // waiting on human judgment
    return 3;
  };
  const dimRank = (id: string) => {
    const idx = DIMENSION_PRIORITY.indexOf(id);
    return idx === -1 ? 999 : idx;
  };

  gappy.sort((a, b) => stateRank(a.state) - stateRank(b.state) || dimRank(a.id) - dimRank(b.id));
  const top = gappy.slice(0, limit).map((d) => ({
    id: String(d.id),
    name: String(d.name ?? d.id),
    state: String(d.state ?? "unknown"),
    human_judgment_required: d.human_judgment_required === true,
    gaps: Array.isArray(d.gaps) ? d.gaps.slice(0, 4).map(String) : [],
    evidence: Array.isArray(d.evidence) ? d.evidence.slice(0, 5) : [],
    ...(Array.isArray(d.human_questions) && d.human_questions.length
      ? { human_questions: d.human_questions.slice(0, 2).map(String) }
      : {}),
  }));

  return {
    top_gaps: top,
    total_gaps: gappy.length,
    omitted_gap_count: Math.max(0, gappy.length - top.length),
  };
}

export function extractTaskKeywords(task: string): string[] {
  const words = task
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set(words)].slice(0, 8);
}

export function inferDimensionsFromTask(task: string): string[] {
  const kws = new Set(extractTaskKeywords(task));
  const matched = new Set<string>();
  for (const hint of TASK_DIMENSION_HINTS) {
    if (hint.keywords.some((k) => kws.has(k))) {
      for (const d of hint.dimensions) matched.add(d);
    }
  }
  return [...matched];
}

function collectMarkdownFiles(root: string, maxDepth = 4, maxFiles = 120): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile() && /\.(md|txt)$/i.test(e.name)) {
        out.push(full);
      }
    }
  };
  // Always prioritize .claude/shared/look-tracker.md if present (active production tracker).
  const tracker = join(root, ".claude", "shared", "look-tracker.md");
  if (existsSync(tracker)) out.push(tracker);
  walk(root, 0);
  return [...new Set(out)];
}

const GAP_MARKER_RE = /\b(not judged|not opened|not measured|not joined|sent back|later:|fails|waiting|wait|untested|placeholder|still|open|missing|todo|tbd|not refreshed|parked|unverified)\b/i;
const CONFLICT_MARKER_RE = /\b(sent back|look fails|not judged|not joined|rejected|waiting|placeholder|parked|fails)\b/i;
const DECISION_STOP_WORDS = new Set([...STOP_WORDS, "look", "looks", "right", "yes", "idea", "plan", "new", "make", "making", "keep", "only", "more", "some", "into", "over", "like", "good", "very"]);

export function getRelienneStatus(
  boardPath: string | null,
  canvasBin: string[] | null,
  workspace: string | null,
  staleDays = 3,
): RelienneBoardStatus | null {
  if (!boardPath || !existsSync(boardPath) || !canvasBin) return null;
  const status: RelienneBoardStatus = {
    board: boardPath,
    synced_at: null,
    board_stale: null,
    decisions_synced_at: null,
    waiting_decisions: null,
    pending_pictures: null,
    pending_models: null,
    pending_rounds: null,
    open_needs: null,
    stale_needs: null,
    stale_days: staleDays,
  };

  if (workspace) {
    const snapPath = join(resolve(workspace), ".leikhus", "relienne-decisions.json");
    if (existsSync(snapPath)) {
      try {
        const snap = JSON.parse(readFileSync(snapPath, "utf8")) as { synced_at?: string };
        if (typeof snap.synced_at === "string") status.decisions_synced_at = snap.synced_at;
      } catch {
        // ignore unreadable snapshot
      }
    }
  }

  // Prefer the board's own sync timestamp from `canvas status --json` so a newer
  // `.leikhus/relienne-decisions.json` export never masks a stale board.
  const boardStatusRes = safeExecJson(canvasBin, ["status", "--file", boardPath, "--json"]);
  if (boardStatusRes.ok && boardStatusRes.data) {
    const syncObj = boardStatusRes.data.sync as { lastSyncedAt?: unknown; stale?: unknown } | undefined;
    if (typeof syncObj?.lastSyncedAt === "string") status.synced_at = syncObj.lastSyncedAt;
    if (typeof syncObj?.stale === "boolean") status.board_stale = syncObj.stale;
    if (typeof boardStatusRes.data.openNeeds === "number") status.open_needs = boardStatusRes.data.openNeeds;
    if (typeof boardStatusRes.data.staleNeeds === "number") status.stale_needs = boardStatusRes.data.staleNeeds;
  }

  try {
    const syncOut = execFileSync(
      canvasBin[0],
      [...canvasBin.slice(1), "sync", "--file", boardPath, "--dry-run"],
      { encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
    );
    const picM = syncOut.match(/(\d+)\s+new\s+pictures?/i);
    const modM = syncOut.match(/(\d+)\s+new\s+3D\s+models?/i);
    const rndM = syncOut.match(/(\d+)\s+new\s+rounds?/i);
    const decM = syncOut.match(/(\d+)\s+new\s+decisions?/i);
    status.pending_pictures = picM ? Number(picM[1]) : 0;
    status.pending_models = modM ? Number(modM[1]) : 0;
    status.pending_rounds = rndM ? Number(rndM[1]) : 0;
    status.waiting_decisions = decM ? Number(decM[1]) : 0;
  } catch (err) {
    status.error = (err as Error).message?.slice(0, 120) || "canvas sync --dry-run failed";
  }

  if (status.open_needs === null || status.stale_needs === null) {
    const needsRes = safeExecJson(canvasBin, ["find", "--file", boardPath, "--type", "need", "--limit", "100", "--json"]);
    if (needsRes.ok && needsRes.data) {
      const items = Array.isArray(needsRes.data.items) ? needsRes.data.items : [];
      status.open_needs = typeof needsRes.data.total === "number" ? needsRes.data.total : items.length;
      const cutoff = Date.now() - staleDays * 86_400_000;
      status.stale_needs = items.filter((it: any) => {
        if (it?.archived) return false;
        const ts = Date.parse(it?.created ?? it?.updated ?? "");
        return Number.isFinite(ts) && ts < cutoff;
      }).length;
    }
  }
  return status;
}

function shortenLine(line: string, cap = 320): string {
  const clean = line.replace(/\s+/g, " ").trim();
  if (clean.length <= cap) return clean;
  const m = GAP_MARKER_RE.exec(clean);
  if (m && m.index > cap * 0.6) {
    const start = Math.max(0, m.index - Math.floor(cap * 0.45));
    const end = Math.min(clean.length, start + cap - 6);
    return `...${clean.slice(start, end).trim()}${end < clean.length ? "..." : ""}`;
  }
  return `${clean.slice(0, cap - 3)}...`;
}

export function analyzeTaskEvidence(opts: {
  task: string;
  workspace: string | null;
  secondaryDirs?: string[];
  boardPath?: string | null;
  canvasBin?: string[] | null;
  gisBin?: string[] | null;
  toolEnv?: Record<string, string>;
}): TaskGapSummary {
  const keywords = extractTaskKeywords(opts.task);
  const matched_dimensions = inferDimensionsFromTask(opts.task);
  const evidence_hits: LocalEvidenceHit[] = [];
  const gapCandidates: Array<{ gap: string; evidence: string[]; source: string; score: number }> = [];

  const searchDirs = [
    ...(opts.workspace && existsSync(opts.workspace) ? [resolve(opts.workspace)] : []),
    ...((opts.secondaryDirs ?? []).filter((d) => existsSync(d)).map((d) => resolve(d))),
  ];

  // 1. Scan workspace docs (prioritizing look-tracker.md and explicit gap/open lines).
  const docHits: LocalEvidenceHit[] = [];
  for (const dir of searchDirs) {
    const files = collectMarkdownFiles(dir);
    for (const file of files) {
      let text: string;
      try {
        const st = statSync(file);
        if (st.size > 600_000) continue;
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      const rel = opts.workspace && file.startsWith(resolve(opts.workspace) + sep)
        ? relative(resolve(opts.workspace), file)
        : file;
      const isTracker = file.endsWith("look-tracker.md");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const low = line.toLowerCase();
        const matchCount = keywords.filter((k) => low.includes(k)).length;
        if (matchCount === 0) continue;
        // Require stronger match for non-tracker docs when multiple keywords exist.
        if (!isTracker && keywords.length >= 2 && matchCount < 2) continue;
        const ref = `${rel}:${i + 1}`;
        const excerpt = shortenLine(line);
        docHits.push({ source: "workspace_doc", ref, excerpt });

        if (GAP_MARKER_RE.test(line)) {
          // Prefer specific open/unjudged/not-joined/later items over generic "now holds" / "replaces build" notes.
          let score = (isTracker ? 50 : 10) + matchCount * 10;
          if (/\bnot judged|not joined|sent back|placeholder|waits for|look fails\b/i.test(line)) score += 28;
          if (/\blater,|\blater:|in work:|running:/i.test(line)) score += 16;
          if (/^-\s*\*\*Joined\b.*not judged yet/i.test(line.trim())) score += 12;
          if (/^\s*-\s*\*\*Joined 2026-12-27|now holds:/i.test(line)) score -= 18;
          const dateM = line.match(/\b20\d{2}-\d{2}-\d{2}\b/);
          if (dateM && dateM[0] >= "2026-12-28") score += 10;
          gapCandidates.push({
            gap: excerpt,
            evidence: [ref],
            source: isTracker ? "production tracker" : "workspace doc",
            score,
          });
        }
      }
    }
  }
  // Keep doc hits concise and tracker-first.
  docHits.sort((a, b) => (a.ref.includes("look-tracker") ? 0 : 1) - (b.ref.includes("look-tracker") ? 0 : 1));
  evidence_hits.push(...docHits.slice(0, 8));

  // 2. Check synced Relienne decisions & detect potential drift/conflicts against open tracker notes.
  const conflictDocPool: Array<{ ref: string; excerpt: string; low: string }> = [];
  for (const h of docHits) {
    if (CONFLICT_MARKER_RE.test(h.excerpt)) {
      conflictDocPool.push({ ref: h.ref, excerpt: h.excerpt, low: h.excerpt.toLowerCase() });
    }
  }
  const decision_conflicts: DecisionConflict[] = [];
  const seenConflicts = new Set<string>();
  for (const dir of searchDirs) {
    const snap = join(dir, ".leikhus", "relienne-decisions.json");
    if (!existsSync(snap)) continue;
    try {
      const parsed = JSON.parse(readFileSync(snap, "utf8")) as { decisions?: Array<any> };
      for (const d of parsed.decisions ?? []) {
        const blob = `${d.title ?? ""} ${d.topic ?? ""} ${d.owner_said ?? ""} ${d.quote ?? ""} ${d.reason ?? ""}`.toLowerCase();
        if (!keywords.some((k) => blob.includes(k))) continue;
        evidence_hits.push({
          source: "relienne_decision",
          ref: `relienne:${d.id}`,
          status: d.status,
          excerpt: shortenLine(`${d.title} (${d.status}${d.owner_said ? `: "${d.owner_said}"` : ""})`),
        });
        if (d.status !== "locked" && d.status !== "chosen") continue;
        const dTokens = [...new Set(
          String(d.title ?? "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .split(/\s+/)
            .filter((w) => w.length >= 3 && !DECISION_STOP_WORDS.has(w)),
        )];
        if (dTokens.length === 0) continue;
        for (const docLine of conflictDocPool) {
          const shared = dTokens.filter((w) => docLine.low.includes(w));
          const needShared = dTokens.length >= 2 ? 2 : 1;
          if (shared.length < needShared) continue;
          const cKey = `${d.id}|${docLine.ref}`;
          if (seenConflicts.has(cKey)) continue;
          seenConflicts.add(cKey);
          decision_conflicts.push({
            decision_id: String(d.id),
            decision_status: String(d.status),
            decision_title: String(d.title),
            decided_on: typeof d.decided_on === "string" ? d.decided_on : null,
            owner_said: d.owner_said ?? d.quote ?? d.reason ?? null,
            doc_ref: docLine.ref,
            doc_excerpt: docLine.excerpt,
            reason: `Open/rejected note overlaps ${d.status} Relienne decision (${shared.join(", ")}) — verify which is current.`,
          });
          if (decision_conflicts.length >= MAX_GAPS) break;
        }
      }
    } catch {
      // ignore malformed snapshot
    }
  }

  // 3. Optional live Relienne board lookup for the primary keyword(s).
  if (opts.boardPath && opts.canvasBin && existsSync(opts.boardPath) && keywords.length) {
    const primary = keywords[0];
    const found = safeExecJson(opts.canvasBin, ["find", "--file", opts.boardPath, "--text", primary, "--limit", "8", "--json"]);
    if (found.ok && Array.isArray(found.data?.items)) {
      let candidates = 0;
      for (const item of found.data.items) {
        if (item.status === "candidate" && item.type === "art") candidates++;
        evidence_hits.push({
          source: "relienne_board",
          ref: `board:${item.id}`,
          status: item.status ?? item.type,
          excerpt: shortenLine(`[${item.type}] ${item.title ?? item.id}`),
        });
      }
      if (candidates > 0) {
        gapCandidates.push({
          gap: `${candidates} visual candidate item(s) for "${primary}" on the Relienne board are still unchosen/unlocked.`,
          evidence: found.data.items.filter((i: any) => i.status === "candidate").slice(0, 4).map((i: any) => `board:${i.id}`),
          source: "relienne board",
          score: 35,
        });
      }
    }
  }

  // 4. Optional GIS lookup for reference patterns matching the task keywords.
  if (opts.gisBin && opts.toolEnv && keywords.length) {
    const info = findGisStats(opts.gisBin, opts.toolEnv);
    if (info.state === "ok") {
      for (const kw of keywords.slice(0, 2)) {
        const res = safeExecJson(opts.gisBin, ["query", "--pattern", kw, "--limit", "2"], opts.toolEnv);
        if (!res.ok || !res.data) continue;
        for (const p of (res.data.patterns ?? []).slice(0, 1)) {
          evidence_hits.push({
            source: "gis_pattern",
            ref: p.evidence?.[0]?.reference ?? p.id,
            excerpt: shortenLine(`${p.context}: ${p.description}`),
          });
        }
        for (const pr of (res.data.principles ?? []).slice(0, 1)) {
          evidence_hits.push({
            source: "gis_principle",
            ref: pr.evidence?.[0]?.reference ?? pr.id,
            excerpt: shortenLine(`${pr.principle} — ${pr.why_it_works}`),
          });
        }
      }
    }
  }

  // Dedupe & cap at 5 concrete gaps with evidence.
  gapCandidates.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const top_gaps: TaskGapSummary["top_gaps"] = [];
  for (const cand of gapCandidates) {
    const key = cand.evidence[0] + "|" + cand.gap.slice(0, 60).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    top_gaps.push({ gap: cand.gap, evidence: cand.evidence, source: cand.source });
    if (top_gaps.length >= MAX_GAPS) break;
  }

  return {
    task: opts.task,
    keywords,
    matched_dimensions,
    top_gaps,
    decision_conflicts: decision_conflicts.slice(0, MAX_GAPS),
    evidence_hits: evidence_hits.slice(0, 12),
    total_evidence_hits: evidence_hits.length,
    note: "Read-only evidence summary; potential conflicts require human verification and never mark anything approved.",
  };
}

export function classifyEmptyResult(
  toolId: string,
  actionId: string,
  rawText: string,
  ctx: {
    workspace: string | null;
    gisBin: string[] | null;
    toolEnv: Record<string, string>;
  },
): { result_reason?: EmptyReason; next_step?: string; extra?: Record<string, unknown> } {
  const trimmed = rawText.trim();
  let parsed: any = null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try { parsed = JSON.parse(trimmed); } catch {}
  }

  if (toolId === "gisbrain" && (actionId === "query-pattern" || actionId === "query-mechanic")) {
    if (!parsed) {
      return {
        result_reason: "not_connected",
        next_step: "Run `gisbrain init` and `bun run seed:gis <path-to-research-reference-dna>`.",
      };
    }
    const total =
      (Array.isArray(parsed.patterns) ? parsed.patterns.length : 0) +
      (Array.isArray(parsed.mappings) ? parsed.mappings.length : 0) +
      (Array.isArray(parsed.principles) ? parsed.principles.length : 0);
    if (total === 0) {
      const info = findGisStats(ctx.gisBin, ctx.toolEnv);
      if (info.state === "not_connected") {
        return {
          result_reason: "not_connected",
          next_step: "Run `gisbrain init` and `bun run seed:gis <path-to-research-reference-dna>`.",
        };
      }
      if (info.state === "empty") {
        return {
          result_reason: "no_data",
          next_step: "The pattern library is initialized but empty (0 games, 0 patterns). Seed it with `bun run seed:gis <path-to-research-reference-dna>`.",
        };
      }
      return {
        result_reason: "no_match",
        next_step: "The pattern library is populated, but no entry matched this query. Try broader single words (e.g., clean, dirt, snow, weather, environment, contrast) or check `gisbrain_stats`.",
      };
    }
  }

  if (toolId === "game-harness") {
    const code = parsed?.diagnostics?.[0]?.code;
    if (code === "missing_profile") {
      const ws = ctx.workspace ?? "<game-folder>";
      return {
        result_reason: "not_connected",
        next_step: `Run \`bun run setup:game ${ws} --write\` to build a draft harness-profile.json from your existing documents (or call game_harness_profile_template).`,
      };
    }
  }

  if (toolId === "game-context" && actionId === "project" && parsed?.data) {
    if (parsed.data.configured === false) {
      const ws = ctx.workspace ?? "<game-folder>";
      return {
        result_reason: "not_connected",
        next_step: `Run \`bun run setup:game ${ws} --write\` to create tooling-workspace.json (or pass the parent workspace root that contains games/<game>/generation-profile.json).`,
      };
    }
    if (parsed.data.gis?.status === "unavailable") {
      const ws = ctx.workspace ?? "<game-folder>";
      return {
        next_step: `Game Context is configured, but its sealed GIS snapshot is not linked (${parsed.data.gis.reason}). Run \`bun run setup:game ${ws} --write --link-gis\` to connect it, or query gisbrain_query_pattern directly.`,
      };
    }
  }

  if (toolId === "relienne" && actionId === "find" && parsed) {
    if (Array.isArray(parsed.items) && parsed.items.length === 0) {
      return {
        result_reason: "no_match",
        next_step: "No board items matched this search text. Try a shorter keyword or omit `text` to see recent items.",
      };
    }
  }

  return {};
}
