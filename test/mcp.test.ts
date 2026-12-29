import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveBin, loadRegistry } from "../server/registry.ts";

const repoRoot = resolve(import.meta.dir, "..");
const reg = loadRegistry(join(repoRoot, "registry/tools.json"));
const installed = reg.tools.every((t) => resolveBin(t));
const base = join(repoRoot, ".test-workspaces");
const runDir = join(base, `mcp-${process.pid}-${Date.now()}`);
const ws = join(runDir, "ws");
const mcpHome = join(runDir, "home");
const boardSrc = join(homedir(), "Documents", "Game Canvas", "Skyscraper Cleaners.gamecanvas");
const board = join(runDir, "board.gamecanvas");
const hasBoard = existsSync(boardSrc);

async function connect(extra: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(repoRoot, "server/mcp.ts")],
    env: {
      ...(process.env as Record<string, string>),
      LEIKHUS_WORKSPACE: ws,
      LEIKHUS_HOME: mcpHome,
      ...extra,
    },
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}
const text = (r: any) => (r.content as { text: string }[]).map((c) => c.text).join("\n");

describe.skipIf(!installed)("MCP server (real tools)", () => {
  beforeAll(async () => {
    mkdirSync(runDir, { recursive: true });
    const ex = Bun.spawnSync([resolveBin(reg.tools[0])![0], "example", "--workspace-root", ws]);
    expect(ex.exitCode).toBe(0);
    if (hasBoard) cpSync(boardSrc, board, { recursive: true });
  });
  afterAll(() => {
    rmSync(runDir, { recursive: true, force: true });
    try {
      rmdirSync(base);
    } catch {
      // Another test file may still hold a subdirectory under .test-workspaces.
    }
  });

  test("lists core read tools plus relienne_sync and doctor by default (relienne_* board reads opt-in)", async () => {
    const c = await connect();
    expect(c.getServerVersion()?.version).toBe("0.4.1");
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([
      "game_context_project",
      "game_context_preview",
      "game_harness_dimensions",
      "gisbrain_stats",
      "relienne_sync",
      "leikhus_doctor",
    ]));
    // Standalone `canvas` CLI is the single board search by default; MCP board reads stay opt-in.
    expect(names).not.toContain("relienne_check");
    expect(names).not.toContain("relienne_find");
    expect(names).not.toContain("relienne_get");
    expect(names).not.toContain("relienne_purposes");
    // Hidden internal probes and write actions are excluded by default to save context tokens.
    expect(names).not.toContain("game_context_capabilities");
    expect(names).not.toContain("game_harness_capabilities");
    expect(names).not.toContain("gisbrain_capabilities");
    expect(names).not.toContain("relienne_schema");
    expect(names).not.toContain("game_context_example");
    expect(names).not.toContain("gisbrain_init");
    expect(names).not.toContain("relienne_suggest_note");
    expect(names).not.toContain("relienne_suggest_purpose");
    expect(names).not.toContain("relienne_need");
    await c.close();
  });

  test("filters tools by LEIKHUS_MCP_TOOLS preset and compacts JSON responses", async () => {
    const canvasOnly = await connect({ LEIKHUS_MCP_TOOLS: "canvas" });
    const cNames = (await canvasOnly.listTools()).tools.map((t) => t.name);
    expect(cNames.sort()).toEqual([
      "leikhus_doctor",
      "relienne_check",
      "relienne_find",
      "relienne_get",
      "relienne_purposes",
      "relienne_sync",
    ]);
    const doc = await canvasOnly.callTool({ name: "leikhus_doctor", arguments: {} });
    expect(doc.isError).toBeFalsy();
    const report = JSON.parse(text(doc));
    expect(report.version).toBe("0.4.1");
    expect(report.mode).toBe("read-only");
    expect(report.toolFilter).toBe("canvas");
    expect(report.tools.find((t: any) => t.id === "relienne").installed).toBe(true);
    expect(report.tools.find((t: any) => t.id === "game-context").filteredOut).toBe(true);
    await canvasOnly.close();

    const coreOnly = await connect({ LEIKHUS_MCP_TOOLS: "core", LEIKHUS_MCP_MAX_CHARS: "1000" });
    const coreNames = (await coreOnly.listTools()).tools.map((t) => t.name);
    expect(coreNames.some((n) => n.startsWith("relienne_"))).toBe(false);
    expect(coreNames).not.toContain("relienne_sync");
    expect(coreNames).toContain("game_harness_dimensions");
    const pv = await coreOnly.callTool({ name: "game_context_preview", arguments: {} });
    const out = text(pv);
    // Large responses respect LEIKHUS_MCP_MAX_CHARS; small JSON is minified (no pretty-print newlines).
    if (out.length > 1000) expect(out).toContain("truncated at 1000 chars");
    else expect(out.includes("\n  ")).toBe(false);
    await coreOnly.close();
  });

  test("runs a real tool on the default workspace", async () => {
    const c = await connect();
    const res = await c.callTool({ name: "game_context_project", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(text(res)).toContain("lantern-garden");
    const pv = await c.callTool({ name: "game_context_preview", arguments: {} });
    expect(pv.isError).toBeFalsy();
    expect(text(pv)).toContain("lantern prop reference sheet");
    await c.close();
  });

  test("exposes the Game Harness dimension tools and runs them on the workspace", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([
      "game_harness_dimensions",
      "game_harness_coverage",
      "game_harness_assess",
      "game_harness_check_profile",
      "game_harness_profile_template",
    ]));
    const tpl = await c.callTool({ name: "game_harness_profile_template", arguments: { game: "demo", traits: "multiplayer" } });
    expect(tpl.isError).toBeFalsy();
    writeFileSync(join(ws, "harness-profile.json"), JSON.stringify(JSON.parse(text(tpl)).data.profile));
    const res = await c.callTool({ name: "game_harness_assess", arguments: { task: "ranked matchmaking and latency" } });
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(text(res));
    expect(out.data.touched.map((t: any) => t.id)).toContain("multiplayer_networking");
    expect(JSON.stringify(out)).not.toMatch(/approved/i);
    const inj = await c.callTool({ name: "game_harness_assess", arguments: { task: 'x","profile_path":"/etc/passwd' } });
    expect(JSON.parse(text(inj)).data?.verdict ?? "invalid").toBeDefined();
    await c.close();
  });

  test("refuses folders outside the allowed roots and bad input", async () => {
    const c = await connect();
    const out = await c.callTool({ name: "game_context_project", arguments: { root: "/etc" } });
    expect(out.isError).toBe(true);
    const bad = await c.callTool({ name: "game_context_preview", arguments: { request: "../../etc/passwd" } });
    expect(bad.isError).toBe(true);
    await c.close();
  });

  test("write tools appear only when explicitly enabled", async () => {
    const c = await connect({ LEIKHUS_MCP_WRITE: "1", LEIKHUS_MCP_TOOLS: "all" });
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toContain("gisbrain_init");
    expect(names).toContain("relienne_sync");
    expect(names).toEqual(expect.arrayContaining(["relienne_suggest_note", "relienne_suggest_purpose", "relienne_need"]));
    await c.close();
  });

  test("relienne_sync enforces root containment, read-only dry-run, and LEIKHUS_MCP_WRITE=1 gating", async () => {
    const syncRepo = join(runDir, "sync-repo");
    mkdirSync(syncRepo, { recursive: true });
    const tplBin = resolveBin(reg.tools.find((t) => t.id === "game-harness")!)!;
    const tpl = Bun.spawnSync([...tplBin, "profile-template", "--game", "mcp-sync-demo", "--traits", "pc"]);
    expect(tpl.exitCode).toBe(0);
    const profile = JSON.parse(tpl.stdout.toString()).data.profile;
    profile.relienne_topic_map = { Lighting: "art_visual_identity" };
    writeFileSync(join(syncRepo, "harness-profile.json"), JSON.stringify(profile, null, 2) + "\n");

    const jsonBoard = join(syncRepo, "board.json");
    writeFileSync(
      jsonBoard,
      JSON.stringify({
        decisions: [
          { id: "d1", title: "Dusk palette", topic: "Lighting", status: "locked", quote: "Amber dusk" },
          { id: "d2", title: "Misc note", topic: "Other", status: "chosen", reason: "Owner preference" },
        ],
        needs: [{ id: "n1", title: "Existing need" }],
      }),
    );

    const symlinkBoard = join(syncRepo, "escape-board.json");
    symlinkSync("/etc/hosts", symlinkBoard);

    const ro = await connect({ LEIKHUS_WORKSPACE: syncRepo });

    // Outside-root board and workspace rejected
    const badBoard = await ro.callTool({ name: "relienne_sync", arguments: { board: "/etc/hosts" } });
    expect(badBoard.isError).toBe(true);
    const badWs = await ro.callTool({ name: "relienne_sync", arguments: { board: jsonBoard, workspace: "/etc" } });
    expect(badWs.isError).toBe(true);
    const badSymlink = await ro.callTool({ name: "relienne_sync", arguments: { board: symlinkBoard } });
    expect(badSymlink.isError).toBe(true);
    const badProfile = await ro.callTool({ name: "relienne_sync", arguments: { board: jsonBoard, profile: "../x.json" } });
    expect(badProfile.isError).toBe(true);
    const badSession = await ro.callTool({ name: "relienne_sync", arguments: { board: jsonBoard, session: "-bad" } });
    expect(badSession.isError).toBe(true);

    // Dry-run works in read-only mode without writing files
    const dryRes = await ro.callTool({
      name: "relienne_sync",
      arguments: { board: jsonBoard, propose_needs: true, needs: [{ title: "Existing need" }, { title: "New MCP question" }] },
    });
    expect(dryRes.isError).toBeFalsy();
    const dryJson = JSON.parse(text(dryRes));
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.changed).toBe(true);
    expect(dryJson.exportedCount).toBe(2);
    expect(dryJson.unmappedTopics).toEqual(["Other"]);
    expect(dryJson.needs.toPost).toHaveLength(1);
    expect(dryJson.needs.skippedDuplicates).toHaveLength(1);
    expect(existsSync(join(syncRepo, ".leikhus/relienne-decisions.json"))).toBe(false);

    // Write and post_needs are blocked in read-only mode
    const blockedWrite = await ro.callTool({ name: "relienne_sync", arguments: { board: jsonBoard, write: true } });
    expect(blockedWrite.isError).toBe(true);
    expect(text(blockedWrite)).toContain("LEIKHUS_MCP_WRITE=1");

    const blockedPost = await ro.callTool({ name: "relienne_sync", arguments: { board: jsonBoard, post_needs: true } });
    expect(blockedPost.isError).toBe(true);
    await ro.close();

    // Missing workspace when LEIKHUS_WORKSPACE is unset
    const noWs = await connect({ LEIKHUS_WORKSPACE: "" });
    const missingWs = await noWs.callTool({ name: "relienne_sync", arguments: { board: jsonBoard } });
    expect(missingWs.isError).toBe(true);
    expect(text(missingWs)).toContain("workspace is required");
    await noWs.close();

    // Write mode enabled via LEIKHUS_MCP_WRITE=1
    const rw = await connect({ LEIKHUS_WORKSPACE: syncRepo, LEIKHUS_MCP_WRITE: "1" });
    const postWithoutWrite = await rw.callTool({ name: "relienne_sync", arguments: { board: jsonBoard, post_needs: true } });
    expect(postWithoutWrite.isError).toBe(true);
    expect(text(postWithoutWrite)).toContain("write=true");

    const writeRes = await rw.callTool({
      name: "relienne_sync",
      arguments: {
        board: jsonBoard,
        write: true,
        propose_needs: true,
        post_needs: true,
        session: "mcp-sync-bot",
        needs: [{ title: "Existing need" }, { title: "New MCP question", dimension: "audio" }],
      },
    });
    expect(writeRes.isError).toBeFalsy();
    const writeJson = JSON.parse(text(writeRes));
    expect(writeJson.dryRun).toBe(false);
    expect(writeJson.changed).toBe(true);
    expect(writeJson.needs.posted).toHaveLength(1);
    expect(writeJson.needs.posted[0].askedBy).toBe("mcp-sync-bot");
    expect(existsSync(join(syncRepo, ".leikhus/relienne-decisions.json"))).toBe(true);

    // Repeat write call is idempotent and deduplicates the posted Need
    const repeatRes = await rw.callTool({
      name: "relienne_sync",
      arguments: {
        board: jsonBoard,
        write: true,
        propose_needs: true,
        post_needs: true,
        needs: [{ title: "Existing need" }, { title: "New MCP question", dimension: "audio" }],
      },
    });
    expect(repeatRes.isError).toBeFalsy();
    const repeatJson = JSON.parse(text(repeatRes));
    expect(repeatJson.changed).toBe(false);
    expect(repeatJson.needs.toPost).toEqual([]);
    expect(repeatJson.needs.posted).toEqual([]);
    await rw.close();
  });

  test.skipIf(!hasBoard)("relienne canvas read actions and relienne_sync work on disposable .gamecanvas copy", async () => {
    const ro = await connect({ LEIKHUS_MCP_TOOLS: "all" });
    const check = await ro.callTool({ name: "relienne_check", arguments: { board } });
    expect(check.isError).toBeFalsy();
    expect(JSON.parse(text(check)).problems).toEqual([]);

    const found = await ro.callTool({ name: "relienne_find", arguments: { board } });
    expect(found.isError).toBeFalsy();
    const items = JSON.parse(text(found)).items as { id: string }[];
    expect(items.length).toBeGreaterThan(0);

    const got = await ro.callTool({ name: "relienne_get", arguments: { board, id: items[0].id } });
    expect(got.isError).toBeFalsy();
    expect(JSON.parse(text(got)).item.id).toBe(items[0].id);

    const purposes = await ro.callTool({ name: "relienne_purposes", arguments: { board } });
    expect(purposes.isError).toBeFalsy();
    expect(Array.isArray(JSON.parse(text(purposes)).approaches)).toBe(true);

    const blocked = await ro.callTool({ name: "relienne_check", arguments: { board: "/etc" } });
    expect(blocked.isError).toBe(true);

    const dryBoardSync = await ro.callTool({ name: "relienne_sync", arguments: { board } });
    expect(dryBoardSync.isError).toBeFalsy();
    const dryBoardJson = JSON.parse(text(dryBoardSync));
    expect(dryBoardJson.dryRun).toBe(true);
    expect(dryBoardJson.boardSource).toBe("gamecanvas");
    expect(dryBoardJson.unmappedTopics).toContain("Other");
    await ro.close();

    const rw = await connect({ LEIKHUS_MCP_WRITE: "1", LEIKHUS_MCP_TOOLS: "all" });
    const note = await rw.callTool({
      name: "relienne_suggest_note",
      arguments: { board, session: "mcp-test", text: "Smoke test note from leikhus-mcp", topic: "general" },
    });
    expect(note.isError).toBeFalsy();
    expect(JSON.parse(text(note)).item.type).toBe("note");

    const need = await rw.callTool({
      name: "relienne_need",
      arguments: { board, session: "mcp-test", title: "Test lighting direction", text: "Warm dusk or crisp noon?" },
    });
    expect(need.isError).toBeFalsy();
    expect(JSON.parse(text(need)).item.askedBy).toBe("mcp-test");

    const purpose = await rw.callTool({
      name: "relienne_suggest_purpose",
      arguments: { board, session: "mcp-test", title: "Dusk contrast pass", job: "feel" },
    });
    expect(purpose.isError).toBeFalsy();
    expect(JSON.parse(text(purpose)).purpose.decision.status).toBe("candidate");

    const boardWriteSync = await rw.callTool({
      name: "relienne_sync",
      arguments: {
        board,
        write: true,
        propose_needs: true,
        post_needs: true,
        session: "mcp-sync-e2e",
      },
    });
    expect(boardWriteSync.isError).toBeFalsy();
    const boardWriteJson = JSON.parse(text(boardWriteSync));
    expect(boardWriteJson.dryRun).toBe(false);
    expect(boardWriteJson.needs.proposedCount).toBeGreaterThan(0);
    expect(boardWriteJson.needs.posted.length).toBe(boardWriteJson.needs.toPost.length);

    const after = await rw.callTool({ name: "relienne_check", arguments: { board } });
    expect(after.isError).toBeFalsy();
    expect(JSON.parse(text(after)).problems).toEqual([]);
    await rw.close();
  }, 20_000);

  test("plugin manifests stay valid and share version 0.4.1", () => {
    const readJson = (p: string) => JSON.parse(readFileSync(join(repoRoot, p), "utf8"));
    const pkg = readJson("package.json");
    const claudePlugin = readJson(".claude-plugin/plugin.json");
    const claudeMarket = readJson(".claude-plugin/marketplace.json");
    const codexPlugin = readJson(".codex-plugin/plugin.json");
    const rootPlugin = readJson("plugin.json");
    const codexMarket = readJson(".agents/plugins/marketplace.json");
    const mcpJson = readJson(".plugin-mcp.json");
    expect(pkg.version).toBe("0.4.1");
    expect(claudePlugin.version).toBe("0.4.1");
    expect(claudeMarket.version).toBe("0.4.1");
    expect(codexPlugin.version).toBe("0.4.1");
    expect(rootPlugin.version).toBe("0.4.1");
    expect(mcpJson.mcpServers.leikhus.env?.LEIKHUS_MCP_TOOLS).toBeUndefined();
    expect(codexPlugin.interface.shortDescription).toBeTruthy();
    expect(codexPlugin.interface.logo).toBe("./brand/leikhus-512.png");
    expect(claudeMarket.plugins[0].name).toBe("leikhus");
    expect(codexMarket.plugins[0].name).toBe("leikhus");
    expect(mcpJson.mcpServers.leikhus.args[0]).toContain("scripts/mcp-launch.sh");
  });

  test("doctor reports ready/not_ready per part with nextStep, empty results explain why, coverage caps at 5 gaps, and snow-cleaning grounds in local evidence", async () => {
    const emptyWs = join(runDir, "empty-ws");
    const emptyHome = join(runDir, "empty-home");
    mkdirSync(emptyWs, { recursive: true });
    mkdirSync(join(emptyHome, "gis"), { recursive: true });

    // Initialize an empty gisbrain DB inside emptyHome to prove no_data distinction.
    const gisBin = resolveBin(reg.tools.find((t) => t.id === "gisbrain")!)!;
    const initRes = Bun.spawnSync([...gisBin, "init"], {
      env: {
        ...(process.env as Record<string, string>),
        GIS_DATA_DIR: join(emptyHome, "gis"),
        GIS_DB_PATH: join(emptyHome, "gis", "gisbrain.db"),
      },
    });
    expect(initRes.exitCode).toBe(0);

    const cEmpty = await connect({ LEIKHUS_WORKSPACE: emptyWs, LEIKHUS_HOME: emptyHome });
    const docEmpty = JSON.parse(text(await cEmpty.callTool({ name: "leikhus_doctor", arguments: {} })));
    expect(docEmpty.overall).toBe("partial"); // workspace is ready; context/harness/gis are not_ready
    expect(docEmpty.parts.workspace.status).toBe("ready");
    expect(docEmpty.parts.game_context.status).toBe("not_ready");
    expect(docEmpty.parts.game_context.nextStep).toContain("setup:game");
    expect(docEmpty.parts.game_harness.status).toBe("not_ready");
    expect(docEmpty.parts.game_harness.nextStep).toContain("setup:game");
    expect(docEmpty.parts.gisbrain.status).toBe("not_ready");
    expect(docEmpty.parts.gisbrain.nextStep).toContain("seed:gis");

    // Empty initialized GIS DB -> result_reason: "no_data"
    const qNoData = JSON.parse(text(await cEmpty.callTool({ name: "gisbrain_query_pattern", arguments: { pattern: "weather" } })));
    expect(qNoData.result_reason).toBe("no_data");
    expect(qNoData.next_step).toContain("seed:gis");

    // missing_profile -> result_reason: "not_connected" + next_step
    const covMissing = await cEmpty.callTool({ name: "game_harness_coverage", arguments: {} });
    expect(covMissing.isError).toBe(true);
    const covMissingJson = JSON.parse(text(covMissing));
    expect(covMissingJson.result_reason).toBe("not_connected");
    expect(covMissingJson.next_step).toContain("setup:game");
    await cEmpty.close();

    // Missing DB file -> result_reason: "not_connected"
    const cNoDb = await connect({ LEIKHUS_WORKSPACE: emptyWs, LEIKHUS_HOME: join(runDir, "nonexistent-home") });
    const qNotConn = JSON.parse(text(await cNoDb.callTool({ name: "gisbrain_query_pattern", arguments: { pattern: "snow" } })));
    expect(qNotConn.result_reason).toBe("not_connected");
    await cNoDb.close();

    // One-command setup (dry-run then --write) on a disposable game workspace with a tracker & research doc.
    const docWs = join(runDir, "snow-game");
    mkdirSync(join(docWs, ".claude", "shared"), { recursive: true });
    writeFileSync(join(docWs, "CONTEXT.md"), "# Demo Game\nSolo and duo cleaning.\n");
    writeFileSync(
      join(docWs, ".claude", "shared", "look-tracker.md"),
      [
        "# Look Tracker",
        "- **Snow and ice on glass:** ledge snow band and steam are not judged yet.",
        "- **Heat add-on:** price 150 is a placeholder, not joined.",
        "- **Snow cleaning:** squeegee melt-water trail sent back for polish.",
      ].join("\n"),
    );

    const drySetup = Bun.spawnSync([process.execPath, join(repoRoot, "scripts", "setup-game.ts"), docWs, "--db", join(emptyHome, "gis", "gisbrain.db"), "--json"]);
    expect(drySetup.exitCode).toBe(0);
    expect(JSON.parse(drySetup.stdout.toString()).dryRun).toBe(true);
    expect(existsSync(join(docWs, "harness-profile.json"))).toBe(false);

    const realSetup = Bun.spawnSync([process.execPath, join(repoRoot, "scripts", "setup-game.ts"), docWs, "--write", "--db", join(emptyHome, "gis", "gisbrain.db"), "--json"]);
    expect(realSetup.exitCode).toBe(0);
    expect(existsSync(join(docWs, "harness-profile.json"))).toBe(true);
    const setupJson = JSON.parse(realSetup.stdout.toString());
    expect(setupJson.readiness.parts.game_harness.status).toBe("ready");

    // Seed emptyHome DB from reference-dna if available locally, to verify no_match vs hits.
    const localDossier = join(homedir(), "Repositories", "game", "games", "skyscraper-cleaners", "research", "reference-dna");
    const seededHome = join(runDir, "seeded-home");
    let useHome = emptyHome;
    if (existsSync(localDossier)) {
      mkdirSync(join(seededHome, "gis"), { recursive: true });
      const pyBin = join(repoRoot, ".tools", "bin", "python3");
      const seed = Bun.spawnSync([pyBin, join(repoRoot, "scripts", "seed-gis.py"), localDossier, "--db", join(seededHome, "gis", "gisbrain.db")]);
      expect(seed.exitCode).toBe(0);
      useHome = seededHome;
    }

    const cReady = await connect({ LEIKHUS_WORKSPACE: docWs, LEIKHUS_HOME: useHome });
    const checkProf = JSON.parse(text(await cReady.callTool({ name: "game_harness_check_profile", arguments: {} })));
    expect(checkProf.data.valid).toBe(true);

    // Coverage caps at 5 gaps with evidence.
    const cov = JSON.parse(text(await cReady.callTool({ name: "game_harness_coverage", arguments: {} })));
    expect(cov.data.top_gaps.length).toBeLessThanOrEqual(5);
    expect(cov.data.top_gaps.length).toBeGreaterThan(0);
    expect(cov.data.total_gaps).toBeGreaterThanOrEqual(cov.data.top_gaps.length);
    expect(typeof cov.data.omitted_gap_count).toBe("number");

    // "What is still missing for snow cleaning?" returns specific grounded gaps citing look-tracker.md lines
    // and flags potential conflicts against synced chosen/locked Relienne decisions.
    mkdirSync(join(docWs, ".leikhus"), { recursive: true });
    writeFileSync(
      join(docWs, ".leikhus", "relienne-decisions.json"),
      JSON.stringify({
        synced_at: "2026-12-28T10:00:00Z",
        decisions: [
          {
            id: "dec-snow-glass",
            title: "Snow and ice on the glass look",
            topic: "glass",
            status: "chosen",
            owner_said: "Yes, looks right",
            decided_on: "2026-12-28",
          },
        ],
      }),
    );

    const snowAssess = JSON.parse(text(await cReady.callTool({ name: "game_harness_assess", arguments: { task: "What is still missing for snow cleaning?" } })));
    expect(snowAssess.data.game_evidence).toBeDefined();
    expect(snowAssess.data.game_evidence.top_gaps.length).toBeGreaterThan(0);
    expect(snowAssess.data.game_evidence.top_gaps.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(snowAssess.data.game_evidence.top_gaps)).toContain("look-tracker.md:");
    expect(snowAssess.data.game_evidence.decision_conflicts.length).toBeGreaterThan(0);
    expect(snowAssess.data.game_evidence.decision_conflicts[0].decision_id).toBe("dec-snow-glass");

    // status:line prints a single line, exits 0, and supports --hook SessionStart JSON.
    const sl = Bun.spawnSync([process.execPath, join(repoRoot, "scripts", "status-line.ts"), docWs], {
      env: { ...(process.env as Record<string, string>), LEIKHUS_HOME: useHome },
    });
    expect(sl.exitCode).toBe(0);
    const slOut = sl.stdout.toString().trim();
    expect(slOut.split("\n")).toHaveLength(1);
    expect(slOut).toContain("Leikhus:");
    const slHook = Bun.spawnSync([process.execPath, join(repoRoot, "scripts", "status-line.ts"), docWs, "--hook"], {
      env: { ...(process.env as Record<string, string>), LEIKHUS_HOME: useHome },
    });
    expect(slHook.exitCode).toBe(0);
    const hookJson = JSON.parse(slHook.stdout.toString());
    expect(hookJson.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(hookJson.hookSpecificOutput.additionalContext).toContain("Leikhus:");

    if (existsSync(localDossier)) {
      const qClean = JSON.parse(text(await cReady.callTool({ name: "gisbrain_query_pattern", arguments: { pattern: "clean" } })));
      expect(qClean.patterns.length).toBeGreaterThan(0);
      const qNoMatch = JSON.parse(text(await cReady.callTool({ name: "gisbrain_query_pattern", arguments: { pattern: "zzzxqwnonexistentterm" } })));
      expect(qNoMatch.result_reason).toBe("no_match");
      expect(qNoMatch.next_step).toContain("gisbrain_stats");
    }
    await cReady.close();
  }, 30_000);
});
