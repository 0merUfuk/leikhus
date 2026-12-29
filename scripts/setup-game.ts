#!/usr/bin/env bun
/**
 * One-command setup for a game workspace (dry-run by default; pass --write to apply).
 *
 * Scans existing project documents to build:
 *   1. A valid draft `harness-profile.json` linked to real existing files & Relienne topic map
 *      (never marks anything reviewed/approved; creates missing file or populates an empty skeleton).
 *   2. A `tooling-workspace.json` for Game Context when `games/<slug>/generation-profile.json` exists.
 *   3. Local GIS pattern library seeding via `scripts/seed-gis.py` when a compatible dossier
 *      (`research/reference-dna`) is found and the DB is empty (or `--gis-corpus` is given).
 *      Pass `--link-gis` with `--write` to also write a sealed snapshot and link it in
 *      `generation-profile.json` (domain file — only touched when explicitly opted in!).
 *   4. Relienne decision sync into `.leikhus/relienne-decisions.json` when a matching board exists.
 *
 * Usage:
 *   bun scripts/setup-game.ts [workspace] [--write] [--force] [--link-gis]
 *     [--game <slug>] [--context-root <dir>] [--board <path>] [--gis-corpus <dir>] [--db <path>] [--json]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import {
  checkReadiness,
  discoverDossierPath,
  findGisStats,
  findMatchingBoard,
} from "../server/readiness.ts";
import { expand, loadRegistry, resolveBin } from "../server/registry.ts";
import { GAME_HARNESS_DIMENSION_IDS, syncRelienneToLeikhus } from "../server/relienne-sync.ts";

const repoRoot = resolve(import.meta.dir, "..");
const registryPath = join(repoRoot, "registry", "tools.json");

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
  "gen-contents",
  "asset-inbox",
  "ui-candidates",
]);

const DIM_DOC_RULES: Array<{ dim: (typeof GAME_HARNESS_DIMENSION_IDS)[number]; pattern: RegExp; note: string }> = [
  { dim: "vision_design_decisions", pattern: /(^|\/)(CONTEXT|DECISIONS|GAME-CONTEXT|README|ROADMAP)\.md$|direction-log\.md$|gdd-reconciliation\.md$/i, note: "Project vision and decision record" },
  { dim: "gameplay_mechanics", pattern: /GAME_GDD\.md$|DEMO_GDD\.md$|gameplay-interaction-framework\.md$|look-tracker\.md$/i, note: "Core gameplay loop and feel documentation" },
  { dim: "content_levels_progression", pattern: /FULL_GAME_PROGRESSION\.md$|level-design\/.*\.md$|ROADMAP\.md$/i, note: "Level, chapter, and progression docs" },
  { dim: "art_visual_identity", pattern: /visual-dna\.json$|style-rules\.json$|dna-direction\.md$|look-tracker\.md$/i, note: "Visual identity and style rules" },
  { dim: "asset_pipeline_provenance", pattern: /generation-profile\.json$|reference-system-spec\.md$|gen-contents\/manifest\.json$|asset-plan.*\.md$/i, note: "Asset pipeline, provenance, and generation rules" },
  { dim: "audio", pattern: /(sound|audio|winter)\/README\.md$|audio.*\.md$/i, note: "Audio documentation" },
  { dim: "ui_ux_onboarding", pattern: /GAME_GDD\.md$|DEMO_GDD\.md$|gta6-ui-study\/.*\.md$|ui.*\.md$/i, note: "UI, HUD, and onboarding documentation" },
  { dim: "controls_input", pattern: /CONTEXT\.md$|GAME_GDD\.md$|gameplay-interaction-framework\.md$/i, note: "Controls and interaction docs" },
  { dim: "engine_build_tech", pattern: /ProjectSettings\/ProjectVersion\.txt$|README\.md$|Packages\/manifest\.json$|tools\/check-unity-results\.py$/i, note: "Engine version and build configuration" },
  { dim: "performance_budgets", pattern: /look-tracker\.md$|verification\.md$|performance.*\.md$/i, note: "Performance tracking and verification notes" },
  { dim: "qa_playtesting", pattern: /verification\.md$|WORKFLOW\.md$|look-tracker\.md$/i, note: "Verification and playtest tracking" },
  { dim: "production_planning_ownership", pattern: /ROADMAP\.md$|WORKFLOW\.md$|sessions\.md$|RELIENNE\.md$|AGENTS\.md$|CLAUDE\.md$/i, note: "Workflow, ownership, and session rules" },
  { dim: "release_platform_store", pattern: /POLICY\.md$|CONTEXT\.md$|release.*\.md$/i, note: "Platform and release policy notes" },
  { dim: "marketing_store_presence", pattern: /marketing.*\.md$|store.*\.md$/i, note: "Store presence documentation" },
  { dim: "legal_rights_compliance", pattern: /POLICY\.md$|LICENSE$|legal.*\.md$|source-qualification\.md$/i, note: "Licensing and source provenance notes" },
  { dim: "accessibility_comfort", pattern: /research\/reference-dna\/volume-3.*\.md$|accessibility.*\.md$/i, note: "Accessibility and readability research" },
  { dim: "analytics_telemetry_crash", pattern: /analytics.*\.md$|telemetry.*\.md$/i, note: "Analytics and telemetry documentation" },
  { dim: "multiplayer_networking", pattern: /DECISIONS\.md$|CONTEXT\.md$|GAME_GDD\.md$/i, note: "Solo/duo and networking decisions" },
  { dim: "persistence_save", pattern: /save.*\.md$|GAME_GDD\.md$/i, note: "Save/checkpoint design references" },
  { dim: "economy_balance", pattern: /FULL_GAME_PROGRESSION\.md$|economy.*\.md$|look-tracker\.md$/i, note: "Economy and pay/progression notes" },
  { dim: "localization", pattern: /Strings\.json$|localiz.*\.md$/i, note: "Localization strings and language references" },
];

const DEFAULT_RELIENNE_TOPIC_MAP: Record<string, (typeof GAME_HARNESS_DIMENSION_IDS)[number]> = {
  glass: "art_visual_identity",
  Tower: "art_visual_identity",
  Environment: "art_visual_identity",
  Lighting: "art_visual_identity",
  Cars: "art_visual_identity",
  People: "art_visual_identity",
  Characters: "art_visual_identity",
  Tools: "gameplay_mechanics",
  Cleaning: "gameplay_mechanics",
  Mechanics: "gameplay_mechanics",
  Controls: "controls_input",
  Audio: "audio",
  Sound: "audio",
  UI: "ui_ux_onboarding",
  HUD: "ui_ux_onboarding",
  Progression: "content_levels_progression",
  Levels: "content_levels_progression",
  Performance: "performance_budgets",
  QA: "qa_playtesting",
  Build: "engine_build_tech",
  Release: "release_platform_store",
  Marketing: "marketing_store_presence",
  Legal: "legal_rights_compliance",
  Accessibility: "accessibility_comfort",
  Narrative: "narrative_writing",
  Multiplayer: "multiplayer_networking",
  Save: "persistence_save",
  Economy: "economy_balance",
  Localization: "localization",
  general: "vision_design_decisions",
};

interface CliOpts {
  workspace: string;
  write: boolean;
  force: boolean;
  linkGis: boolean;
  game?: string;
  contextRoot?: string;
  board?: string;
  gisCorpus?: string;
  dbPath: string;
  json: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliOpts {
  const defaultDb = process.env.GIS_DB_PATH ?? join(process.env.LEIKHUS_HOME ?? join(homedir(), ".config", "leikhus"), "gis", "gisbrain.db");
  const opts: CliOpts = {
    workspace: process.cwd(),
    write: false,
    force: false,
    linkGis: false,
    dbPath: defaultDb,
    json: false,
    help: false,
  };
  let posSet = false;
  const take = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") { opts.help = true; return opts; }
    if (a === "--write") { opts.write = true; continue; }
    if (a === "--force") { opts.force = true; continue; }
    if (a === "--link-gis") { opts.linkGis = true; continue; }
    if (a === "--json") { opts.json = true; continue; }
    if (a === "--game") { opts.game = take(i++, a); continue; }
    if (a === "--context-root") { opts.contextRoot = take(i++, a); continue; }
    if (a === "--board") { opts.board = take(i++, a); continue; }
    if (a === "--gis-corpus") { opts.gisCorpus = take(i++, a); continue; }
    if (a === "--db") { opts.dbPath = take(i++, a); continue; }
    if (a.startsWith("-")) throw new Error(`Unknown flag: ${a}`);
    if (!posSet) { opts.workspace = a; posSet = true; continue; }
    throw new Error(`Unexpected extra argument: ${a}`);
  }
  opts.workspace = resolve(expand(opts.workspace));
  if (opts.contextRoot) opts.contextRoot = resolve(expand(opts.contextRoot));
  if (opts.board) opts.board = resolve(expand(opts.board));
  if (opts.gisCorpus) opts.gisCorpus = resolve(expand(opts.gisCorpus));
  opts.dbPath = resolve(expand(opts.dbPath));
  return opts;
}

function collectFiles(root: string, maxDepth = 4, maxFiles = 500): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        // Keep .claude/shared (active look-tracker & sound READMEs) but skip .claude/worktrees.
        if (SKIP_DIRS.has(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile()) {
        out.push(relative(root, full).split(sep).join("/"));
      }
    }
  };
  // Explicitly check known nested locations that may be deeper or under dotfiles.
  for (const rel of [
    ".claude/shared/look-tracker.md",
    ".claude/shared/cleaning-feel/sounds/winter/README.md",
    "Assets/Resources/Strings.json",
    "ProjectSettings/ProjectVersion.txt",
    "Packages/manifest.json",
    "gen-contents/manifest.json",
  ]) {
    if (existsSync(join(root, rel))) out.push(rel);
  }
  walk(root, 0);
  return [...new Set(out)].sort();
}

function detectGameSlug(workspace: string, explicit?: string): string {
  if (explicit) return explicit;
  const base = basename(workspace);
  if (existsSync(join(workspace, "games")) && statSync(join(workspace, "games")).isDirectory()) {
    const games = readdirSync(join(workspace, "games"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(workspace, "games", e.name, "generation-profile.json")))
      .map((e) => e.name)
      .sort();
    if (games.length === 1) return games[0];
    if (games.includes("skyscraper-cleaners")) return "skyscraper-cleaners";
    if (games.length > 0) return games[0];
  }
  return base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "my-game";
}

function detectTraits(workspace: string, files: string[]): string[] {
  const traits = new Set<string>(["pc"]);
  if (files.some((f) => f === "ProjectSettings/ProjectVersion.txt" || /\.glb$|\.fbx$|\.shader$/i.test(f))) {
    traits.add("three_d");
  }
  if (files.some((f) => /Strings\.json$/i.test(f))) traits.add("multi_language");

  let sampleText = "";
  for (const rel of ["CONTEXT.md", "DECISIONS.md", "README.md", "docs/gdd/GAME_GDD.md", ".claude/shared/look-tracker.md"]) {
    const full = join(workspace, rel);
    if (!existsSync(full)) continue;
    try {
      const st = statSync(full);
      if (st.size < 300_000) sampleText += "\n" + readFileSync(full, "utf8").slice(0, 20_000);
    } catch {}
  }
  if (/\b(co-op|duo|two-player|multiplayer|1[–-]2 players)\b/i.test(sampleText)) traits.add("multiplayer");
  if (/\b(checkpoint|save system|persistence|save)\b/i.test(sampleText)) traits.add("has_save");
  if (/\b(pay|price|upgrade|money|economy|currency)\b/i.test(sampleText)) traits.add("has_economy");
  if (/\b(EN and TR|localization|Turkish|multi-language)\b/i.test(sampleText)) traits.add("multi_language");
  return [...traits].sort();
}

function buildDraftProfile(workspace: string, gameSlug: string, files: string[]): {
  profile: Record<string, any>;
  linkedFilesCount: number;
  coveredDimensions: number;
} {
  const traits = detectTraits(workspace, files);
  const dimensions: Record<string, any> = {};
  let linkedFilesCount = 0;
  let coveredDimensions = 0;

  for (const dim of GAME_HARNESS_DIMENSION_IDS) {
    const matchedFiles = new Map<string, string>();
    for (const rule of DIM_DOC_RULES) {
      if (rule.dim !== dim) continue;
      for (const f of files) {
        if (matchedFiles.size >= 4) break;
        if (rule.pattern.test(f) && !matchedFiles.has(f)) {
          matchedFiles.set(f, rule.note);
        }
      }
    }
    const evidence = [...matchedFiles.entries()].map(([path, note]) => ({
      kind: "file",
      path,
      source: "human_claim",
      note: `${note} (draft link)`,
    }));
    if (evidence.length > 0) {
      dimensions[dim] = { applies: true, decisions: [], evidence };
      linkedFilesCount += evidence.length;
      coveredDimensions++;
    } else if (
      (dim === "multiplayer_networking" && !traits.includes("multiplayer")) ||
      (dim === "persistence_save" && !traits.includes("has_save")) ||
      (dim === "economy_balance" && !traits.includes("has_economy")) ||
      (dim === "localization" && !traits.includes("multi_language")) ||
      dim === "business_monetization" ||
      dim === "live_ops_community" ||
      dim === "online_services_security" ||
      dim === "trust_safety_moderation" ||
      dim === "narrative_writing"
    ) {
      dimensions[dim] = { applies: false, reason: "TODO: confirm whether this applies to the game" };
    } else {
      dimensions[dim] = { applies: true, decisions: [], evidence: [] };
    }
  }

  const profile = {
    schema: "game-harness.profile.v1",
    game: gameSlug,
    map_version: 1,
    traits,
    draft_setup: {
      generator: "leikhus-setup",
      generated_at: new Date().toISOString(),
      note: "Draft built from existing project documents; nothing here is owner-approved.",
    },
    relienne_topic_map: DEFAULT_RELIENNE_TOPIC_MAP,
    dimensions,
  };
  return { profile, linkedFilesCount, coveredDimensions };
}

function isEmptyProfileSkeleton(path: string): boolean {
  if (!existsSync(path)) return true;
  try {
    const p = JSON.parse(readFileSync(path, "utf8")) as { dimensions?: Record<string, { evidence?: unknown[]; review?: unknown }> };
    if (!p.dimensions) return true;
    return Object.values(p.dimensions).every((d) => (!d.evidence || d.evidence.length === 0) && !d.review);
  } catch {
    return false;
  }
}

function detectContextRoot(workspace: string, gameSlug: string, explicit?: string): { root: string; game: string; ready: boolean } | null {
  const candidates = [
    ...(explicit ? [explicit] : []),
    workspace,
    ...(existsSync(join(workspace, "generation-profile.json")) ? [resolve(workspace, "../..")] : []),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "games", gameSlug, "generation-profile.json")) &&
        existsSync(join(c, "games", gameSlug, "gen-contents", "manifest.json"))) {
      return { root: c, game: gameSlug, ready: existsSync(join(c, "tooling-workspace.json")) };
    }
  }
  return null;
}

function runPython(pyBin: string, script: string, args: string[]): any {
  const out = execFileSync(pyBin, [script, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function main() {
  let opts: CliOpts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) {
    console.error(`Error: ${(e as Error).message}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log("Usage: bun scripts/setup-game.ts [workspace] [--write] [--force] [--link-gis] [--game <slug>] [--context-root <dir>] [--board <path>] [--gis-corpus <dir>] [--db <path>] [--json]");
    process.exit(0);
  }
  if (!existsSync(opts.workspace) || !statSync(opts.workspace).isDirectory()) {
    console.error(`Error: workspace directory not found: ${opts.workspace}`);
    process.exit(1);
  }

  const reg = loadRegistry(registryPath);
  const byId = new Map(reg.tools.map((t) => [t.id, t]));
  const toolEnv = {
    GIS_DATA_DIR: join(opts.dbPath, ".."),
    GIS_DB_PATH: opts.dbPath,
    PYTHON_DOTENV_DISABLED: "1",
  };
  const gameSlug = detectGameSlug(opts.workspace, opts.game);
  const files = collectFiles(opts.workspace);
  const actions: Array<{ step: string; status: string; detail: string; path?: string }> = [];

  // 1. Draft harness-profile.json
  const profilePath = join(opts.workspace, "harness-profile.json");
  const draft = buildDraftProfile(opts.workspace, gameSlug, files);
  const profileExists = existsSync(profilePath);
  const canWriteProfile = !profileExists || isEmptyProfileSkeleton(profilePath) || opts.force;
  if (canWriteProfile) {
    if (opts.write) {
      writeFileSync(profilePath, JSON.stringify(draft.profile, null, 2) + "\n", "utf8");
      actions.push({
        step: "harness_profile",
        status: profileExists ? "updated_empty_skeleton" : "created",
        path: profilePath,
        detail: `Linked ${draft.linkedFilesCount} existing file(s) across ${draft.coveredDimensions} active dimensions (draft, unreviewed).`,
      });
    } else {
      actions.push({
        step: "harness_profile",
        status: "would_create",
        path: profilePath,
        detail: `Would link ${draft.linkedFilesCount} existing file(s) across ${draft.coveredDimensions} active dimensions.`,
      });
    }
  } else {
    actions.push({
      step: "harness_profile",
      status: "kept_existing",
      path: profilePath,
      detail: "Existing harness-profile.json already has evidence or review entries (pass --force to replace).",
    });
  }

  // 2. Game Context tooling-workspace.json
  const ctxInfo = detectContextRoot(opts.workspace, gameSlug, opts.contextRoot);
  if (ctxInfo) {
    const descPath = join(ctxInfo.root, "tooling-workspace.json");
    if (!existsSync(descPath)) {
      const wsId = basename(ctxInfo.root).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "game-workspace";
      const descriptor = {
        schema_version: 1,
        workspace_id: wsId,
        label: `${gameSlug} workspace (configured by leikhus-setup)`,
        tools: {
          ce: {
            game: ctxInfo.game,
            profile: `games/${ctxInfo.game}/generation-profile.json`,
            artifact_dir: "exports",
          },
        },
      };
      if (opts.write) {
        writeFileSync(descPath, JSON.stringify(descriptor, null, 2) + "\n", "utf8");
        mkdirSync(join(ctxInfo.root, "exports"), { recursive: true });
        actions.push({
          step: "game_context",
          status: "created",
          path: descPath,
          detail: `Configured Game Context for game "${ctxInfo.game}" at ${ctxInfo.root}.`,
        });
      } else {
        actions.push({
          step: "game_context",
          status: "would_create",
          path: descPath,
          detail: `Would configure Game Context for game "${ctxInfo.game}" at ${ctxInfo.root}.`,
        });
      }
    } else {
      actions.push({
        step: "game_context",
        status: "kept_existing",
        path: descPath,
        detail: "tooling-workspace.json already exists.",
      });
    }
  } else {
    actions.push({
      step: "game_context",
      status: "skipped",
      detail: "No games/<slug>/generation-profile.json + manifest.json found here (pass --context-root if docs live in another repo).",
    });
  }

  // 3. GIS pattern library seeding (and optional sealed snapshot link)
  const gisBin = byId.get("gisbrain") ? resolveBin(byId.get("gisbrain")!) : null;
  const gisInfo = findGisStats(gisBin, toolEnv);
  const corpusPath =
    opts.gisCorpus ??
    discoverDossierPath(opts.workspace) ??
    (ctxInfo ? discoverDossierPath(ctxInfo.root) : null);
  const seedScript = join(repoRoot, "scripts", "seed-gis.py");
  const pyBin = join(repoRoot, ".tools", "bin", "python3");
  const pyExe = existsSync(pyBin) ? pyBin : "python3";

  if (corpusPath && (gisInfo.state !== "ok" || opts.gisCorpus || opts.linkGis)) {
    const snapPath = ctxInfo ? join(ctxInfo.root, ".leikhus", "gis-snapshot.db") : undefined;
    const args = [corpusPath, "--db", opts.dbPath];
    if (opts.write && snapPath && opts.linkGis) args.push("--snapshot-out", snapPath);
    if (!opts.write) args.push("--dry-run");
    const res = runPython(pyExe, seedScript, args);
    actions.push({
      step: "gisbrain",
      status: res.status,
      path: opts.dbPath,
      detail: opts.write
        ? `DB status=${res.status}; games=${res.counts?.games ?? res.games}, patterns=${res.counts?.patterns ?? 0}, principles=${res.counts?.design_principles ?? 0}.`
        : `Would seed from ${corpusPath} (${res.planned_counts?.games ?? res.games} games, ${res.planned_counts?.patterns ?? 0} patterns, ${res.planned_counts?.design_principles ?? 0} principles).`,
    });

    if (opts.write && opts.linkGis && ctxInfo && res.snapshot_path && res.snapshot_sha256) {
      const gpPath = join(ctxInfo.root, "games", ctxInfo.game, "generation-profile.json");
      const gp = JSON.parse(readFileSync(gpPath, "utf8")) as Record<string, any>;
      gp.gis = {
        enabled: true,
        mode: "installed",
        distribution_version: "0.3.0a2",
        workspace: ".leikhus",
        request: {
          snapshot_path: "gis-snapshot.db",
          snapshot_sha256: res.snapshot_sha256,
          generation_ids: res.generation_ids,
          limit: 10,
        },
      };
      writeFileSync(gpPath, JSON.stringify(gp, null, 2) + "\n", "utf8");
      actions.push({
        step: "game_context_gis_link",
        status: "linked",
        path: gpPath,
        detail: `Linked sealed GIS snapshot (.leikhus/gis-snapshot.db, sha256=${String(res.snapshot_sha256).slice(0, 12)}...).`,
      });
    }
  } else if (gisInfo.state === "ok") {
    actions.push({
      step: "gisbrain",
      status: "already_ready",
      path: opts.dbPath,
      detail: gisInfo.reason,
    });
  } else {
    actions.push({
      step: "gisbrain",
      status: "skipped",
      detail: "No research/reference-dna dossier found (pass --gis-corpus <dir>).",
    });
  }

  // 4. Relienne decision sync
  const boardDirs = reg.roots.filter((r) => /relienne|game canvas/i.test(r));
  const boardPath = opts.board ?? findMatchingBoard(opts.workspace, boardDirs);
  if (boardPath && existsSync(boardPath) && (opts.write || profileExists)) {
    try {
      const syncRes = syncRelienneToLeikhus({
        boardPath,
        repoDir: opts.workspace,
        write: opts.write,
      });
      actions.push({
        step: "relienne_sync",
        status: opts.write ? (syncRes.changed ? "synced" : "up_to_date") : "previewed",
        path: syncRes.snapshotPath,
        detail: syncRes.summary,
      });
    } catch (e) {
      actions.push({
        step: "relienne_sync",
        status: "skipped",
        detail: (e as Error).message,
      });
    }
  } else if (boardPath) {
    actions.push({
      step: "relienne_sync",
      status: "would_sync",
      path: boardPath,
      detail: `Would sync locked/chosen decisions from ${basename(boardPath)} after creating harness-profile.json.`,
    });
  } else {
    actions.push({
      step: "relienne_sync",
      status: "skipped",
      detail: "No matching .gamecanvas board found in allowed roots.",
    });
  }

  const readiness = checkReadiness({
    registryPath,
    workspace: opts.workspace,
    roots: reg.roots,
    toolEnv,
  });

  const output = {
    dryRun: !opts.write,
    workspace: opts.workspace,
    game: gameSlug,
    actions,
    readiness,
  };

  if (opts.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`Leikhus setup (${output.dryRun ? "dry-run — pass --write to apply" : "applied"}) for ${gameSlug}`);
  console.log(`Workspace: ${opts.workspace}\n`);
  for (const a of actions) {
    console.log(`- ${a.step}: [${a.status}] ${a.detail}`);
  }
  console.log(`\nReadiness: ${readiness.overall}`);
  for (const [k, part] of Object.entries(readiness.parts)) {
    console.log(`  - ${k}: ${part.status} — ${part.reason}${part.nextStep ? ` | next: ${part.nextStep}` : ""}`);
  }
}

main();
