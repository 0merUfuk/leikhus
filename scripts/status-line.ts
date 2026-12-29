#!/usr/bin/env bun
/**
 * One-line session-start status combining Relienne and Leikhus.
 * Strictly read-only and always exits 0 so SessionStart hooks never block work.
 *
 * Usage:
 *   bun scripts/status-line.ts [workspace] [--board <path>] [--stale-days <n>] [--json] [--hook]
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { checkReadiness, findMatchingBoard, getRelienneStatus } from "../server/readiness.ts";
import { expand, loadRegistry, resolveBin } from "../server/registry.ts";

const repoRoot = resolve(import.meta.dir, "..");
const registryPath = join(repoRoot, "registry", "tools.json");

function parseArgs(argv: string[]) {
  let workspace = process.cwd();
  let board: string | undefined;
  let staleDays = 3;
  let json = false;
  let hook = false;
  let posSet = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { json = true; continue; }
    if (a === "--hook") { hook = true; continue; }
    if (a === "--board" && argv[i + 1]) { board = resolve(expand(argv[++i])); continue; }
    if (a === "--stale-days" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 1) staleDays = Math.trunc(n);
      continue;
    }
    if (!a.startsWith("-") && !posSet) { workspace = resolve(expand(a)); posSet = true; }
  }
  return { workspace, board, staleDays, json, hook };
}

function formatDateShort(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "never";
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const reg = loadRegistry(registryPath);
  const dataDir = process.env.LEIKHUS_HOME ?? join(homedir(), ".config", "leikhus");
  const toolEnv = {
    GIS_DATA_DIR: process.env.GIS_DATA_DIR ?? join(dataDir, "gis"),
    GIS_DB_PATH: process.env.GIS_DB_PATH ?? join(dataDir, "gis", "gisbrain.db"),
    PYTHON_DOTENV_DISABLED: "1",
  };

  const readiness = checkReadiness({
    registryPath,
    workspace: existsSync(opts.workspace) ? opts.workspace : null,
    roots: reg.roots,
    toolEnv,
  });

  const relTool = reg.tools.find((t) => t.id === "relienne");
  const canvasBin = relTool ? resolveBin(relTool) : null;
  const boardDirs = reg.roots.filter((r) => /relienne|game canvas/i.test(r));
  const boardPath = opts.board ?? findMatchingBoard(opts.workspace, boardDirs);
  const relStatus = getRelienneStatus(boardPath, canvasBin, opts.workspace, opts.staleDays);

  let relSummary = "Relienne: not installed";
  if (relStatus) {
    const staleTag = relStatus.board_stale ? " (stale)" : "";
    const bits: string[] = [`synced ${formatDateShort(relStatus.synced_at)}${staleTag}`];
    if (!relStatus.decisions_synced_at) bits.push("decisions unsynced");
    if (relStatus.waiting_decisions !== null) {
      bits.push(`${relStatus.waiting_decisions} waiting decision${relStatus.waiting_decisions === 1 ? "" : "s"}`);
    }
    const pendingTotal =
      (relStatus.pending_pictures ?? 0) +
      (relStatus.pending_models ?? 0) +
      (relStatus.pending_rounds ?? 0);
    if (pendingTotal > 0) {
      bits.push(`${pendingTotal} unimported (${relStatus.pending_pictures ?? 0} pic/${relStatus.pending_models ?? 0} 3D/${relStatus.pending_rounds ?? 0} rnd)`);
    }
    if (relStatus.open_needs !== null) {
      const staleNote = (relStatus.stale_needs ?? 0) > 0 ? ` (${relStatus.stale_needs} >${relStatus.stale_days}d)` : "";
      bits.push(`${relStatus.open_needs} open need${relStatus.open_needs === 1 ? "" : "s"}${staleNote}`);
    }
    if (relStatus.error) bits.push("sync check failed");
    relSummary = `Relienne: ${bits.join(" · ")}`;
  } else if (canvasBin) {
    relSummary = "Relienne: no board found";
  }

  const gh = readiness.parts.game_harness;
  const ghDetails = gh.details as { withEvidence?: number; activeDimensions?: number } | undefined;
  const ghLabel =
    gh.status === "ready" && ghDetails?.activeDimensions
      ? `harness ${ghDetails.withEvidence ?? 0}/${ghDetails.activeDimensions}`
      : `harness ${gh.status}`;
  const gisLabel = `gis ${readiness.parts.gisbrain.status}`;
  const ctxLabel = `context ${readiness.parts.game_context.status}`;
  const leikhusSummary = `Leikhus: ${readiness.overall} (${ghLabel}, ${gisLabel}, ${ctxLabel})`;

  const line = `${relSummary} | ${leikhusSummary}`;

  if (opts.json) {
    console.log(JSON.stringify({ line, relienne: relStatus, leikhus: readiness }, null, 2));
    return;
  }
  if (opts.hook) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: line,
      },
    }));
    return;
  }
  console.log(line);
}

main();
