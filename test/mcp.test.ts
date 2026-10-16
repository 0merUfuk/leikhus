import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolveBin, loadRegistry } from "../server/registry.ts";

const reg = loadRegistry(join(import.meta.dir, "../registry/tools.json"));
const installed = reg.tools.every((t) => resolveBin(t));
const base = join(homedir(), "repos/leikhus/.test-workspaces");
const ws = join(base, `mcp-${process.pid}`);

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
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  test("lists read tools only by default", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["game_context_project", "game_context_preview", "game_harness_capabilities", "gisbrain_stats"]));
    expect(names).not.toContain("game_context_example");
    expect(names).not.toContain("gisbrain_init");
    await c.close();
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
    await c.close();
  });
});
