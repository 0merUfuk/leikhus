import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveBin, loadRegistry } from "../server/registry.ts";

const reg = loadRegistry(join(import.meta.dir, "../registry/tools.json"));
const installed = reg.tools.every((t) => resolveBin(t));
const base = join(homedir(), "Repositories/leikhus/.test-workspaces");
const ws = join(base, `mcp-${process.pid}`);
const boardSrc = join(homedir(), "Documents", "Game Canvas", "Skyscraper Cleaners.gamecanvas");
const board = join(base, `board-${process.pid}.gamecanvas`);
const hasBoard = existsSync(boardSrc);

async function connect(extra: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, "../server/mcp.ts")],
    env: { ...(process.env as Record<string, string>), LEIKHUS_WORKSPACE: ws, LEIKHUS_HOME: join(base, "home"), ...extra },
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}
const text = (r: any) => (r.content as { text: string }[]).map((c) => c.text).join("\n");

describe.skipIf(!installed)("MCP server (real tools)", () => {
  beforeAll(async () => {
    mkdirSync(base, { recursive: true });
    const ex = Bun.spawnSync([resolveBin(reg.tools[0])![0], "example", "--workspace-root", ws]);
    expect(ex.exitCode).toBe(0);
    if (hasBoard) cpSync(boardSrc, board, { recursive: true });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  test("lists non-hidden read tools only by default", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([
      "game_context_project",
      "game_context_preview",
      "game_harness_dimensions",
      "gisbrain_stats",
      "relienne_check",
      "relienne_find",
      "relienne_get",
      "relienne_purposes",
    ]));
    // Hidden internal probes are excluded by default to save context tokens.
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
    expect(cNames.sort()).toEqual(["leikhus_doctor", "relienne_check", "relienne_find", "relienne_get", "relienne_purposes"]);
    const doc = await canvasOnly.callTool({ name: "leikhus_doctor", arguments: {} });
    expect(doc.isError).toBeFalsy();
    const report = JSON.parse(text(doc));
    expect(report.mode).toBe("read-only");
    expect(report.toolFilter).toBe("canvas");
    expect(report.tools.find((t: any) => t.id === "relienne").installed).toBe(true);
    expect(report.tools.find((t: any) => t.id === "game-context").filteredOut).toBe(true);
    await canvasOnly.close();

    const coreOnly = await connect({ LEIKHUS_MCP_TOOLS: "core", LEIKHUS_MCP_MAX_CHARS: "1000" });
    const coreNames = (await coreOnly.listTools()).tools.map((t) => t.name);
    expect(coreNames.some((n) => n.startsWith("relienne_"))).toBe(false);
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
    expect(names).toEqual(expect.arrayContaining(["game_harness_dimensions", "game_harness_coverage", "game_harness_assess", "game_harness_check_profile", "game_harness_profile_template"]));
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
    const c = await connect({ LEIKHUS_MCP_WRITE: "1" });
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toContain("gisbrain_init");
    expect(names).toEqual(expect.arrayContaining(["relienne_suggest_note", "relienne_suggest_purpose", "relienne_need"]));
    await c.close();
  });

  test.skipIf(!hasBoard)("relienne canvas read actions work and session writes stay behind LEIKHUS_MCP_WRITE=1", async () => {
    const ro = await connect();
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
    await ro.close();

    const rw = await connect({ LEIKHUS_MCP_WRITE: "1" });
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

    const after = await rw.callTool({ name: "relienne_check", arguments: { board } });
    expect(after.isError).toBeFalsy();
    expect(JSON.parse(text(after)).problems).toEqual([]);
    await rw.close();
  });

  test("plugin manifests stay valid and share the package version", () => {
    const repo = join(import.meta.dir, "..");
    const readJson = (p: string) => JSON.parse(require("node:fs").readFileSync(join(repo, p), "utf8"));
    const pkg = readJson("package.json");
    const claudePlugin = readJson(".claude-plugin/plugin.json");
    const claudeMarket = readJson(".claude-plugin/marketplace.json");
    const codexPlugin = readJson(".codex-plugin/plugin.json");
    const rootPlugin = readJson("plugin.json");
    const codexMarket = readJson(".agents/plugins/marketplace.json");
    const mcpJson = readJson(".plugin-mcp.json");
    expect(claudePlugin.version).toBe(pkg.version);
    expect(claudeMarket.version).toBe(pkg.version);
    expect(codexPlugin.version).toBe(pkg.version);
    expect(rootPlugin.version).toBe(pkg.version);
    expect(codexPlugin.interface.shortDescription).toBeTruthy();
    expect(codexPlugin.interface.logo).toBe("./brand/leikhus-512.png");
    expect(claudeMarket.plugins[0].name).toBe("leikhus");
    expect(codexMarket.plugins[0].name).toBe("leikhus");
    expect(mcpJson.mcpServers.leikhus.args[0]).toContain("scripts/mcp-launch.sh");
  });
});
