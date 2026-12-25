import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  GAME_HARNESS_DIMENSION_IDS,
  normalizeNeedText,
  syncRelienneToLeikhus,
  type ProposedNeed,
  type RelienneBoard,
  type RelienneDecision,
  type RelienneNeed,
  type SyncedDecisionRecord,
  type SyncOptions,
  type SyncResult,
} from "../server/relienne-sync.ts";

export {
  GAME_HARNESS_DIMENSION_IDS,
  normalizeNeedText,
  syncRelienneToLeikhus,
  type ProposedNeed,
  type RelienneBoard,
  type RelienneDecision,
  type RelienneNeed,
  type SyncedDecisionRecord,
  type SyncOptions,
  type SyncResult,
};

const USAGE = `Usage: bun scripts/sync-relienne.ts <board.gamecanvas|board.json> <repo-dir> [profile.json] [options]

Options:
  --write               Apply .leikhus/relienne-decisions.json and harness-profile.json updates (default: dry-run)
  --propose-needs       Compute and deduplicate Needs You proposals (from --needs-json or game-harness coverage)
  --post-needs          Post non-duplicate Needs You items to the board (requires --write)
  --needs-json <path>   JSON file containing explicit ProposedNeed[]
  --as <session>        Session attribution for --post-needs (default: leikhus-sync)
  --profile <name>      Override profile filename (default: harness-profile.json)
  -h, --help            Show this help message`;

function failUsage(message: string): never {
  console.error(`Error: ${message}\n\n${USAGE}`);
  process.exit(1);
}

export function parseCliArgs(argv: string[]): SyncOptions & { help?: boolean } {
  const positionals: string[] = [];
  let write = false;
  let proposeNeeds = false;
  let postNeeds = false;
  let needsJsonPath: string | undefined;
  let session: string | undefined;
  let profileFlag: string | undefined;

  const takeValue = (flag: string, i: number, inlineVal?: string): { val: string; nextIndex: number } => {
    if (inlineVal !== undefined) {
      if (inlineVal.length === 0) failUsage(`Missing value for ${flag}`);
      return { val: inlineVal, nextIndex: i };
    }
    const next = argv[i + 1];
    if (next === undefined || next.length === 0 || next.startsWith("--")) {
      failUsage(`Missing value for ${flag}`);
    }
    return { val: next, nextIndex: i + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      return { boardPath: "", repoDir: "", help: true };
    }
    if (arg === "--write") {
      write = true;
      continue;
    }
    if (arg === "--propose-needs") {
      proposeNeeds = true;
      continue;
    }
    if (arg === "--post-needs") {
      postNeeds = true;
      continue;
    }
    if (arg === "--needs-json" || arg.startsWith("--needs-json=")) {
      const inline = arg.includes("=") ? arg.slice("--needs-json=".length) : undefined;
      const { val, nextIndex } = takeValue("--needs-json", i, inline);
      needsJsonPath = val;
      i = nextIndex;
      continue;
    }
    if (arg === "--as" || arg.startsWith("--as=")) {
      const inline = arg.includes("=") ? arg.slice("--as=".length) : undefined;
      const { val, nextIndex } = takeValue("--as", i, inline);
      session = val;
      i = nextIndex;
      continue;
    }
    if (arg === "--profile" || arg.startsWith("--profile=")) {
      const inline = arg.includes("=") ? arg.slice("--profile=".length) : undefined;
      const { val, nextIndex } = takeValue("--profile", i, inline);
      profileFlag = val;
      i = nextIndex;
      continue;
    }
    if (arg.startsWith("-")) {
      failUsage(`Unknown flag: ${arg}`);
    }
    positionals.push(arg);
  }

  if (positionals.length < 2) {
    failUsage("Both <board.gamecanvas|board.json> and <repo-dir> are required");
  }
  if (positionals.length > 3) {
    failUsage(`Unexpected extra positional argument: ${positionals[3]}`);
  }

  const [boardPath, repoDir, positionalProfile] = positionals;
  const profileName = profileFlag ?? positionalProfile;

  let needs: ProposedNeed[] | undefined;
  if (needsJsonPath !== undefined) {
    const absNeeds = resolve(needsJsonPath);
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(absNeeds, "utf8"));
    } catch (err) {
      failUsage(`Failed to read --needs-json (${absNeeds}): ${(err as Error).message}`);
    }
    if (!Array.isArray(parsed)) {
      failUsage("--needs-json must contain a JSON array of ProposedNeed objects");
    }
    needs = parsed as ProposedNeed[];
    proposeNeeds = true;
  }

  if (postNeeds && !write) {
    failUsage("--post-needs requires --write");
  }

  return {
    boardPath,
    repoDir,
    ...(profileName !== undefined ? { profileName } : {}),
    write,
    proposeNeeds,
    postNeeds,
    ...(needs !== undefined ? { needs } : {}),
    ...(session !== undefined ? { session } : {}),
  };
}

if (import.meta.main) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  try {
    const result = syncRelienneToLeikhus(parsed);
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  }
}
