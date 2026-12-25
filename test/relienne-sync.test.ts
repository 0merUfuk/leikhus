import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseCliArgs, syncRelienneToLeikhus } from "../scripts/sync-relienne.ts";
import { GAME_HARNESS_DIMENSION_IDS, normalizeNeedText } from "../server/relienne-sync.ts";
import { loadRegistry, resolveBin } from "../server/registry.ts";

const repoRoot = resolve(import.meta.dir, "..");
const reg = loadRegistry(join(repoRoot, "registry", "tools.json"));
const canvasBin = resolveBin(reg.tools.find((t) => t.id === "relienne")!);
const harnessBin = resolveBin(reg.tools.find((t) => t.id === "game-harness")!);
const realBoardSrc = join(homedir(), "Documents", "Game Canvas", "Skyscraper Cleaners.gamecanvas");
const hasRealBoardAndCanvas = Boolean(canvasBin && existsSync(realBoardSrc));
const hasHarness = Boolean(harnessBin);

const disposableRoot = join(repoRoot, ".test-workspaces");
const tempDirs: string[] = [];

function makeTempDir(prefix: string, underRepo = false): string {
  const parent = underRepo ? disposableRoot : tmpdir();
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, prefix));
  tempDirs.push(dir);
  return dir;
}

function setupRepoFixture(
  dir: string,
  topicMap: Record<string, string> = { Lighting: "art_visual_identity", UI: "ui_ux_onboarding" },
  extraProfile: Record<string, unknown> = {},
): string {
  const repoDir = join(dir, "game-repo");
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(
    join(repoDir, "harness-profile.json"),
    JSON.stringify(
      {
        game: "test-game",
        traits: [],
        relienne_topic_map: topicMap,
        dimensions: {},
        ...extraProfile,
      },
      null,
      2,
    ) + "\n",
  );
  return repoDir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  try {
    rmdirSync(disposableRoot);
  } catch {
    // Another test file may still have an active subdir, or directory does not exist.
  }
});

describe("Relienne -> Leikhus bridge (flat JSON & core semantics)", () => {
  test("exports locked and chosen decisions with rationale, excludes candidate/superseded/archived/rationale-less", () => {
    const tmp = makeTempDir("leikhus-relienne-");
    const boardPath = join(tmp, "board.json");
    const repoDir = setupRepoFixture(tmp);

    writeFileSync(
      boardPath,
      JSON.stringify({
        decisions: [
          {
            id: "d4",
            title: "Rope feel",
            topic: "Controls",
            status: "locked",
            reason: "Responsive swing",
          },
          {
            id: "d1",
            title: "Noir lighting",
            topic: "Lighting",
            status: "locked",
            decision: { ownerSaid: "High contrast silhouette", by: "owner", at: "2026-12-01T10:00:00Z" },
          },
          {
            id: "d2",
            title: "Draft HUD",
            topic: "UI",
            status: "candidate",
            reason: "Testing",
          },
          {
            id: "d3",
            title: "Locked no reason",
            topic: "Audio",
            status: "locked",
            reason: "   ",
            quote: "",
          },
          {
            id: "d5",
            title: "Minimalist HUD",
            topic: "UI",
            status: "chosen",
            quote: "Keep screen clear",
            page: "https://example.test/p1",
          },
          {
            id: "d6",
            title: "Title style",
            topic: "Other",
            status: "chosen",
            ownerSaid: "Bold serif",
          },
          {
            id: "d7",
            title: "Old camera",
            topic: "Other",
            status: "superseded",
            reason: "Replaced",
          },
          {
            id: "d8",
            title: "Archived lock",
            topic: "Lighting",
            status: "locked",
            reason: "Archived",
            archived: true,
          },
        ],
      }),
    );

    const res = syncRelienneToLeikhus(boardPath, repoDir, { write: true });

    expect(res.dryRun).toBe(false);
    expect(res.boardSource).toBe("json");
    expect(res.exportedCount).toBe(4);
    expect(res.counts).toEqual({
      totalDecisionsOnBoard: 8,
      exportedCount: 4,
      lockedCount: 2,
      chosenCount: 2,
      skippedCandidateOrOther: 3,
      skippedMissingRationale: 1,
      mappedDecisionCount: 2,
      unmappedDecisionCount: 2,
    });
    expect(res.mappedDimensions).toEqual(["art_visual_identity", "ui_ux_onboarding"]);
    expect(res.unmappedTopics).toEqual(["Controls", "Other"]);

    const snapshot = JSON.parse(readFileSync(res.snapshotPath, "utf8"));
    expect(snapshot.schema).toBe("leikhus.relienne-decisions.v1");
    expect(snapshot.counts).toEqual({
      total_synced: 4,
      locked: 2,
      chosen: 2,
      mapped: 2,
      unmapped: 2,
    });
    expect(snapshot.decisions.map((d: any) => d.id)).toEqual(["d1", "d4", "d5", "d6"]);
    expect(snapshot.decisions[0]).toMatchObject({
      id: "d1",
      status: "locked",
      owner_said: "High contrast silhouette",
      dimension: "art_visual_identity",
      decided_by: "owner",
    });

    const updatedProfile = JSON.parse(readFileSync(join(repoDir, "harness-profile.json"), "utf8"));
    expect(updatedProfile.dimensions.art_visual_identity.evidence).toEqual([
      {
        kind: "file",
        path: ".leikhus/relienne-decisions.json",
        source: "automated",
        note: "Synced locked/chosen owner decisions from Relienne",
      },
    ]);
    expect(updatedProfile.dimensions.ui_ux_onboarding.evidence).toEqual([
      {
        kind: "file",
        path: ".leikhus/relienne-decisions.json",
        source: "automated",
        note: "Synced locked/chosen owner decisions from Relienne",
      },
    ]);
  });

  test("defaults to dry-run without writing, then writes and stays idempotent on repeat", () => {
    const tmp = makeTempDir("leikhus-dryrun-");
    const boardPath = join(tmp, "board.json");
    const repoDir = setupRepoFixture(
      tmp,
      { Lighting: "art_visual_identity" },
      {
        dimensions: {
          art_visual_identity: {
            applies: true,
            decisions: [],
            evidence: [".leikhus/relienne-decisions.json"], // legacy string evidence should upgrade on write
          },
        },
      },
    );
    writeFileSync(
      boardPath,
      JSON.stringify({
        decisions: [{ id: "d1", title: "Lighting", topic: "Lighting", status: "locked", quote: "Warm dusk" }],
      }),
    );

    const profileBefore = readFileSync(join(repoDir, "harness-profile.json"), "utf8");

    // 1. Default dry-run
    const dry = syncRelienneToLeikhus(boardPath, repoDir);
    expect(dry.dryRun).toBe(true);
    expect(dry.changed).toBe(true);
    expect(dry.snapshotChanged).toBe(true);
    expect(dry.profileChanged).toBe(true);
    expect(existsSync(dry.snapshotPath)).toBe(false);
    expect(readFileSync(join(repoDir, "harness-profile.json"), "utf8")).toBe(profileBefore);

    // 2. First write
    const firstWrite = syncRelienneToLeikhus({ boardPath, repoDir, write: true });
    expect(firstWrite.dryRun).toBe(false);
    expect(firstWrite.changed).toBe(true);
    expect(firstWrite.snapshotChanged).toBe(true);
    expect(firstWrite.profileChanged).toBe(true);
    expect(existsSync(firstWrite.snapshotPath)).toBe(true);
    const firstSnapshotRaw = readFileSync(firstWrite.snapshotPath, "utf8");
    const firstSyncedAt = JSON.parse(firstSnapshotRaw).synced_at;
    const firstMtime = statSync(firstWrite.snapshotPath).mtimeMs;

    // 3. Repeat write is idempotent and preserves synced_at
    const secondWrite = syncRelienneToLeikhus({ boardPath, repoDir, write: true });
    expect(secondWrite.changed).toBe(false);
    expect(secondWrite.snapshotChanged).toBe(false);
    expect(secondWrite.profileChanged).toBe(false);
    const secondSnapshotRaw = readFileSync(secondWrite.snapshotPath, "utf8");
    expect(JSON.parse(secondSnapshotRaw).synced_at).toBe(firstSyncedAt);
    expect(statSync(secondWrite.snapshotPath).mtimeMs).toBe(firstMtime);
  });

  test("handles invalid topic mappings, applies=false dimensions, and surfaces unmapped topics in summary", () => {
    const tmp = makeTempDir("leikhus-topics-");
    const boardPath = join(tmp, "board.json");
    const repoDir = setupRepoFixture(
      tmp,
      {
        Lighting: "art_visual_identity",
        Bogus: "not_a_real_dimension",
        Audio: "audio",
      },
      {
        dimensions: {
          audio: { applies: false, decisions: [], evidence: [] },
        },
      },
    );
    writeFileSync(
      boardPath,
      JSON.stringify({
        decisions: [
          { id: "d1", title: "Dusk", topic: "Lighting", status: "locked", quote: "Amber" },
          { id: "d2", title: "Foo", topic: "Bogus", status: "chosen", reason: "Because" },
          { id: "d3", title: "Silence", topic: "Audio", status: "locked", reason: "Ambient only" },
          { id: "d4", title: "Misc A", topic: "Other", status: "chosen", quote: "Keep" },
          { id: "d5", title: "Misc B", topic: "Other", status: "locked", quote: "Strict" },
          { id: "d6", title: "Untagged", status: "chosen", reason: "No topic field" },
        ],
      }),
    );

    const res = syncRelienneToLeikhus({ boardPath, repoDir, write: true });
    expect(res.invalidTopicMappings).toEqual([{ topic: "Bogus", dimension: "not_a_real_dimension" }]);
    expect(res.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("not_a_real_dimension"),
        expect.stringContaining("audio is declared applies=false"),
      ]),
    );
    expect(res.unmappedTopics).toEqual(["Other", "(none)"]);
    expect(res.unmappedTopicDetails).toEqual([
      { topic: "Other", count: 2, decisionIds: ["d4", "d5"] },
      { topic: "(none)", count: 1, decisionIds: ["d6"] },
    ]);
    expect(res.summary).toContain("Unmapped topics: Other (2), (none) (1).");

    const profile = JSON.parse(readFileSync(res.profilePath, "utf8"));
    expect(profile.dimensions.audio.applies).toBe(false);
    expect(profile.dimensions.audio.evidence).toEqual([]);
  });

  test("rejects escaping profile paths, missing board/profile, and unsafe sessions", () => {
    const tmp = makeTempDir("leikhus-validate-");
    const boardPath = join(tmp, "board.json");
    const repoDir = setupRepoFixture(tmp);
    writeFileSync(boardPath, JSON.stringify({ decisions: [] }));

    expect(() => syncRelienneToLeikhus({ boardPath: join(tmp, "missing.json"), repoDir })).toThrow(
      /Relienne board not found/,
    );
    expect(() => syncRelienneToLeikhus({ boardPath, repoDir, profileName: "../escape.json" })).toThrow(
      /Invalid profile path/,
    );
    expect(() => syncRelienneToLeikhus({ boardPath, repoDir, profileName: "/etc/passwd" })).toThrow(
      /Invalid profile path/,
    );
    expect(() => syncRelienneToLeikhus({ boardPath, repoDir, profileName: "missing.json" })).toThrow(
      /Leikhus profile not found/,
    );
    expect(() => syncRelienneToLeikhus({ boardPath, repoDir, session: "-bad" })).toThrow(/Invalid session name/);
    expect(() =>
      syncRelienneToLeikhus({ boardPath, repoDir, proposeNeeds: true, postNeeds: true, write: false }),
    ).toThrow(/requires write mode/);
  });

  test("CLI parser validates flags and options cleanly", () => {
    const ok = parseCliArgs(["board.json", "./repo", "--write", "--propose-needs", "--post-needs", "--as", "ci-bot"]);
    expect(ok).toMatchObject({
      boardPath: "board.json",
      repoDir: "./repo",
      write: true,
      proposeNeeds: true,
      postNeeds: true,
      session: "ci-bot",
    });

    const badFlag = Bun.spawnSync([
      process.execPath,
      join(repoRoot, "scripts/sync-relienne.ts"),
      "board.json",
      "./repo",
      "--unknown-flag",
    ]);
    expect(badFlag.exitCode).not.toBe(0);

    const postWithoutWrite = Bun.spawnSync([
      process.execPath,
      join(repoRoot, "scripts/sync-relienne.ts"),
      "board.json",
      "./repo",
      "--post-needs",
    ]);
    expect(postWithoutWrite.exitCode).not.toBe(0);
  });
});

describe("Reverse loop (Needs You proposals & deduplication)", () => {
  test("deduplicates explicit Needs by exact title, dimension tag, token Jaccard, substring, and intra-batch duplicates", () => {
    const tmp = makeTempDir("leikhus-needs-dedup-");
    const boardPath = join(tmp, "board.json");
    const repoDir = setupRepoFixture(tmp);

    expect(normalizeNeedText("Art_Visual_Identity!!")).toBe("art visual identity");

    writeFileSync(
      boardPath,
      JSON.stringify({
        decisions: [],
        needs: [
          { id: "n1", title: "Pick camera angle for dusk level", text: "Top-down or isometric?" },
          { id: "n2", title: "Audio mix direction", text: "Focus on wind [dimension:audio]" },
          { id: "n3", title: "Owner judgment needed: art visual identity" },
          { id: "n4", title: "Choose save slot persistence model across chapters" },
          { id: "n5", title: "Archived question", archived: true },
        ],
      }),
    );

    const proposals = [
      { title: "Pick camera angle for dusk level!" }, // exact normalized title -> n1
      { title: "Completely different title", dimension: "audio" }, // [dimension:audio] tag -> n2
      { title: "Visual polish", dimension: "art_visual_identity" }, // title mentions dimension -> n3
      { title: "Choose save slot persistence model" }, // substring >= 12 chars -> n4
      { title: "Save slot persistence model across chapters choose" }, // Jaccard >= 0.75 -> n4
      { title: "Archived question" }, // n5 is archived, so this IS new
      { title: "Define accessibility subtitle sizing", dimension: "accessibility_comfort", text: "Minimum pt size?" },
      { title: "Define accessibility subtitle sizing", dimension: "accessibility_comfort" }, // intra-batch duplicate
    ];

    // Dry-run proposeNeeds: writes nothing
    const dry = syncRelienneToLeikhus({
      boardPath,
      repoDir,
      proposeNeeds: true,
      needs: proposals,
    });
    expect(dry.needs?.existingCount).toBe(4);
    expect(dry.needs?.proposedCount).toBe(8);
    expect(dry.needs?.toPost.map((p) => p.title)).toEqual([
      "Archived question",
      "Define accessibility subtitle sizing",
    ]);
    expect(dry.needs?.skippedDuplicates).toHaveLength(6);
    expect(dry.needs?.posted).toEqual([]);

    // Write + postNeeds: appends only the 2 non-duplicates
    const posted = syncRelienneToLeikhus({
      boardPath,
      repoDir,
      write: true,
      proposeNeeds: true,
      postNeeds: true,
      needs: proposals,
      session: "qa-bot",
    });
    expect(posted.needs?.posted).toHaveLength(2);
    expect(posted.needs?.posted.every((p) => p.askedBy === "qa-bot" && p.status === "posted")).toBe(true);

    // Repeat write + postNeeds: all 8 now deduplicated
    const repeat = syncRelienneToLeikhus({
      boardPath,
      repoDir,
      write: true,
      proposeNeeds: true,
      postNeeds: true,
      needs: proposals,
      session: "qa-bot",
    });
    expect(repeat.needs?.toPost).toEqual([]);
    expect(repeat.needs?.posted).toEqual([]);
    expect(repeat.needs?.skippedDuplicates).toHaveLength(8);
  });

  test.skipIf(!hasHarness)("validates synced harness-profile.json with game-harness check-profile & auto-derives human-judgment Needs", () => {
    const tmp = makeTempDir("leikhus-harness-");
    const boardPath = join(tmp, "board.json");
    const repoDir = join(tmp, "game-repo");
    mkdirSync(repoDir, { recursive: true });

    // Generate a canonical starter profile from game-harness itself
    const tpl = Bun.spawnSync([...harnessBin!, "profile-template", "--game", "test-sync", "--traits", "pc"]);
    expect(tpl.exitCode).toBe(0);
    const starterProfile = JSON.parse(tpl.stdout.toString()).data.profile;
    starterProfile.relienne_topic_map = { Lighting: "art_visual_identity" };
    writeFileSync(join(repoDir, "harness-profile.json"), JSON.stringify(starterProfile, null, 2) + "\n");

    writeFileSync(
      boardPath,
      JSON.stringify({
        decisions: [
          { id: "d1", title: "Lighting", topic: "Lighting", status: "locked", quote: "Noir dusk" },
          { id: "d2", title: "Misc", topic: "Other", status: "chosen", reason: "Owner preference" },
        ],
        needs: [],
      }),
    );

    const res = syncRelienneToLeikhus({
      boardPath,
      repoDir,
      write: true,
      proposeNeeds: true,
    });

    expect(res.mappedDimensions).toEqual(["art_visual_identity"]);
    expect(res.unmappedTopics).toEqual(["Other"]);

    const realRepoDir = realpathSync(repoDir);

    // Verify synced harness-profile.json passes game-harness check-profile
    const check = Bun.spawnSync([
      ...harnessBin!,
      "check-profile",
      "--workspace",
      realRepoDir,
      "--request",
      JSON.stringify({ profile_path: "harness-profile.json" }),
    ]);
    expect(check.exitCode).toBe(0);
    expect(JSON.parse(check.stdout.toString()).data.valid).toBe(true);

    // Verify coverage runs and auto-derived Needs come strictly from human_judgment_required dimensions
    const cov = Bun.spawnSync([
      ...harnessBin!,
      "coverage",
      "--workspace",
      realRepoDir,
      "--request",
      JSON.stringify({ profile_path: "harness-profile.json" }),
    ]);
    expect(cov.exitCode).toBe(0);
    const covData = JSON.parse(cov.stdout.toString()).data;
    expect(covData.dimensions).toHaveLength(GAME_HARNESS_DIMENSION_IDS.length);

    const humanDims = new Set(
      covData.dimensions
        .filter(
          (d: any) =>
            d.human_judgment_required === true &&
            d.state !== "review_claimed_current" &&
            d.state !== "declared_not_applicable" &&
            d.state !== "not_in_scope",
        )
        .map((d: any) => d.id),
    );
    expect(res.needs?.proposedCount).toBe(humanDims.size);
    for (const p of res.needs?.toPost ?? []) {
      expect(humanDims.has(p.dimension)).toBe(true);
    }
  });
});

describe.skipIf(!hasRealBoardAndCanvas || !hasHarness)(
  "Disposable Skyscraper Cleaners.gamecanvas E2E sync & reverse loop",
  () => {
    test("reads real board via canvas find, maps topics, validates with game-harness, and posts deduped Needs safely", () => {
      const tmp = makeTempDir("board-e2e-", true);
      const disposableBoard = join(tmp, "Skyscraper Cleaners.gamecanvas");
      cpSync(realBoardSrc, disposableBoard, { recursive: true });

      const repoDir = join(tmp, "skyscraper-repo");
      mkdirSync(repoDir, { recursive: true });
      const tpl = Bun.spawnSync([
        ...harnessBin!,
        "profile-template",
        "--game",
        "skyscraper-cleaners",
        "--traits",
        "pc",
      ]);
      expect(tpl.exitCode).toBe(0);
      const profile = JSON.parse(tpl.stdout.toString()).data.profile;
      profile.relienne_topic_map = {
        Environment: "art_visual_identity",
        Lighting: "art_visual_identity",
        UI: "ui_ux_onboarding",
        Audio: "audio",
        Controls: "controls_input",
        Gameplay: "gameplay_mechanics",
      };
      writeFileSync(join(repoDir, "harness-profile.json"), JSON.stringify(profile, null, 2) + "\n");

      // 1. Dry-run read via `canvas find`
      const dry = syncRelienneToLeikhus({ boardPath: disposableBoard, repoDir });
      expect(dry.dryRun).toBe(true);
      expect(dry.boardSource).toBe("gamecanvas");
      expect(dry.counts.lockedCount).toBeGreaterThan(0);
      expect(dry.counts.chosenCount).toBeGreaterThan(0);
      expect(dry.exportedCount).toBe(dry.counts.lockedCount + dry.counts.chosenCount);
      expect(dry.unmappedTopics).toContain("Other");
      expect(dry.summary).toContain("Other");
      expect(existsSync(dry.snapshotPath)).toBe(false);

      // 2. Write + proposeNeeds + postNeeds on disposable board copy
      const firstWrite = syncRelienneToLeikhus({
        boardPath: disposableBoard,
        repoDir,
        write: true,
        proposeNeeds: true,
        postNeeds: true,
        session: "leikhus-e2e-test",
      });
      expect(firstWrite.dryRun).toBe(false);
      expect(firstWrite.changed).toBe(true);
      expect(existsSync(firstWrite.snapshotPath)).toBe(true);
      expect(firstWrite.needs?.proposedCount).toBeGreaterThan(0);
      expect(firstWrite.needs?.posted.length).toBe(firstWrite.needs?.toPost.length);

      // Verify synced profile passes game-harness check-profile
      const checkProfile = Bun.spawnSync([
        ...harnessBin!,
        "check-profile",
        "--workspace",
        repoDir,
        "--request",
        JSON.stringify({ profile_path: "harness-profile.json" }),
      ]);
      expect(checkProfile.exitCode).toBe(0);
      expect(JSON.parse(checkProfile.stdout.toString()).data.valid).toBe(true);

      // Verify disposable board remains completely valid under `canvas check`
      const checkBoard = Bun.spawnSync([...canvasBin!, "check", "--file", disposableBoard, "--json"]);
      expect(checkBoard.exitCode).toBe(0);
      expect(JSON.parse(checkBoard.stdout.toString()).problems).toEqual([]);

      // 3. Second run must be idempotent for decisions/profile AND deduplicate all Needs
      const secondWrite = syncRelienneToLeikhus({
        boardPath: disposableBoard,
        repoDir,
        write: true,
        proposeNeeds: true,
        postNeeds: true,
        session: "leikhus-e2e-test",
      });
      expect(secondWrite.changed).toBe(false);
      expect(secondWrite.snapshotChanged).toBe(false);
      expect(secondWrite.profileChanged).toBe(false);
      expect(secondWrite.needs?.toPost).toEqual([]);
      expect(secondWrite.needs?.posted).toEqual([]);
      expect(secondWrite.needs?.skippedDuplicates.length).toBe(secondWrite.needs?.proposedCount);
    });
  },
);
