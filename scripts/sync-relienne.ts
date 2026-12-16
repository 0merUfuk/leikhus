import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join, resolve } from "path";

export interface RelienneDecision {
  id: string;
  title: string;
  topic: string;
  status: string;
  reason?: string;
}

export interface RelienneBoard {
  decisions?: RelienneDecision[];
}

export interface SyncResult {
  exportedCount: number;
  mappedDimensions: string[];
  unmappedTopics: string[];
  snapshotPath: string;
}

export function syncRelienneToLeikhus(
  boardPath: string,
  repoDir: string,
  profileName = "harness-profile.json"
): SyncResult {
  const absBoard = resolve(boardPath);
  const absRepo = resolve(repoDir);
  const profilePath = join(absRepo, profileName);

  if (!existsSync(absBoard)) {
    throw new Error(`Relienne board not found: ${absBoard}`);
  }
  if (!existsSync(profilePath)) {
    throw new Error(`Leikhus profile not found: ${profilePath}`);
  }

  const board: RelienneBoard = JSON.parse(readFileSync(absBoard, "utf8"));
  const profile = JSON.parse(readFileSync(profilePath, "utf8"));
  const topicMap: Record<string, string> = profile.relienne_topic_map || {};

  const locked = (board.decisions || []).filter(
    (d) => d.status === "locked" && typeof d.reason === "string" && d.reason.trim().length > 0
  );

  const unmappedTopics = new Set<string>();
  const mappedDimensions = new Set<string>();

  for (const d of locked) {
    const dim = topicMap[d.topic];
    if (!dim) {
      unmappedTopics.add(d.topic);
    } else {
      mappedDimensions.add(dim);
    }
  }

  const leikhusDir = join(absRepo, ".leikhus");
  mkdirSync(leikhusDir, { recursive: true });
  const relSnapshot = ".leikhus/relienne-decisions.json";
  const snapshotPath = join(absRepo, relSnapshot);

  writeFileSync(
    snapshotPath,
    JSON.stringify(
      {
        synced_at: new Date().toISOString(),
        source_board: absBoard,
        locked_decisions: locked,
      },
      null,
      2
    )
  );

  profile.dimensions = profile.dimensions || {};
  for (const dim of mappedDimensions) {
    const existing: string[] = Array.isArray(profile.dimensions[dim]?.evidence)
      ? profile.dimensions[dim].evidence
      : [];
    if (!existing.includes(relSnapshot)) {
      profile.dimensions[dim] = {
        ...profile.dimensions[dim],
        evidence: [...existing, relSnapshot],
      };
    }
  }

  writeFileSync(profilePath, JSON.stringify(profile, null, 2));

  return {
    exportedCount: locked.length,
    mappedDimensions: [...mappedDimensions],
    unmappedTopics: [...unmappedTopics],
    snapshotPath,
  };
}

if (import.meta.main) {
  const [boardPath, repoDir, profileName] = process.argv.slice(2);
  if (!boardPath || !repoDir) {
    console.error("Usage: bun scripts/sync-relienne.ts <board.json> <repo-dir> [profile.json]");
    process.exit(1);
  }
  const result = syncRelienneToLeikhus(boardPath, repoDir, profileName);
  console.log(JSON.stringify(result, null, 2));
}
