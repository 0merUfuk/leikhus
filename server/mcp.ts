#!/usr/bin/env bun
/**
 * Leikhus MCP server (stdio). Lets Claude, Codex or any MCP client use Game Context,
 * Game Harness and Game Intelligence through the same registry the dashboard uses.
 *
 * Safe by default: only read actions are exposed, folders must stay inside the allowed
 * roots, arguments are validated and passed as separate arguments (no shell).
 *
 * Env: LEIKHUS_WORKSPACE (default workspace folder), LEIKHUS_ROOTS (allowed folders, comma list),
 *      LEIKHUS_MCP_WRITE=1 (also expose actions that change files), LEIKHUS_HOME (data folder).
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ParamError, buildArgs, expand, loadRegistry, resolveBin, type Action, type Param, type Tool } from "./registry.ts";

const root = resolve(import.meta.dir, "..");
const TIMEOUT_MS = 60_000;
const MAX_OUT = 256 * 1024;

const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const allowWrite = process.env.LEIKHUS_MCP_WRITE === "1";
const defaultWorkspace = process.env.LEIKHUS_WORKSPACE ? resolve(expand(process.env.LEIKHUS_WORKSPACE)) : "";
const dataDir = process.env.LEIKHUS_HOME ?? process.env.AITD_HOME ?? join(homedir(), ".config", "leikhus");

const reg = loadRegistry(process.env.LEIKHUS_REGISTRY ?? join(root, "registry", "tools.json"));
const roots = [...new Set([...(list(process.env.LEIKHUS_ROOTS).length ? list(process.env.LEIKHUS_ROOTS) : reg.roots), join(root, ".workspaces"), ...(defaultWorkspace ? [defaultWorkspace] : [])])];
const toolEnv = {
  GIS_DATA_DIR: process.env.GIS_DATA_DIR ?? join(dataDir, "gis"),
  GIS_DB_PATH: process.env.GIS_DB_PATH ?? join(dataDir, "gis", "gisbrain.db"),
  PYTHON_DOTENV_DISABLED: "1",
};

const isWorkspaceParam = (p: Param) => p.type === "dir" && (p.name === "root" || p.name === "ws");
const name = (t: Tool, a: Action) => `${t.id}_${a.id}`.replace(/[^a-zA-Z0-9]+/g, "_");

function run(exe: string, argv: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    let out = ""; let truncated = false;
    const child = spawn(exe, argv, { cwd: homedir(), env: { ...process.env, ...toolEnv, NO_COLOR: "1", TERM: "dumb", CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => { out += "\n(timed out)"; child.kill("SIGKILL"); }, TIMEOUT_MS);
    const take = (b: Buffer) => { if (truncated) return; out += b.toString("utf8"); if (out.length > MAX_OUT) { out = out.slice(0, MAX_OUT) + "\n(output truncated)"; truncated = true; } };
    child.stdout.on("data", take); child.stderr.on("data", take);
    child.on("error", (e) => { clearTimeout(timer); done({ code: null, out: `failed to start: ${e.message}` }); });
    child.on("close", (code) => { clearTimeout(timer); done({ code, out }); });
  });
}

const server = new McpServer({ name: "leikhus", version: "0.1.0" });

for (const tool of reg.tools) {
  const bin = resolveBin(tool);
  if (!bin) continue; // not installed: do not advertise
  for (const action of tool.actions) {
    if (action.tier === "write" && !allowWrite) continue;
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const p of action.params ?? []) {
      const base = z.string().describe(isWorkspaceParam(p) ? `${p.label}. Optional: defaults to the configured workspace.` : p.label + (p.default ? ` (default ${p.default})` : ""));
      shape[p.name] = isWorkspaceParam(p) || !p.required || p.default ? base.optional() : base;
    }
    server.registerTool(
      name(tool, action),
      {
        title: `${tool.name}: ${action.label}`,
        description: [`${tool.name}. ${action.label}.`, action.desc, tool.summary, action.tier === "write" ? "Changes files." : "Read only."].filter(Boolean).join(" "),
        inputSchema: shape,
        annotations: { readOnlyHint: action.tier === "read", destructiveHint: false, openWorldHint: false },
      },
      async (input: Record<string, unknown>) => {
        const params: Record<string, unknown> = { ...input };
        for (const p of action.params ?? []) {
          if (!params[p.name]) {
            if (isWorkspaceParam(p) && defaultWorkspace) params[p.name] = defaultWorkspace;
            else if (p.default) params[p.name] = p.default;
          }
        }
        let args: string[];
        try { args = buildArgs(action, params, roots); }
        catch (e) {
          if (e instanceof ParamError) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
          throw e;
        }
        const [exe, ...prefix] = bin;
        const res = await run(exe, [...prefix, ...args]);
        return { isError: res.code !== 0, content: [{ type: "text" as const, text: res.out.trim() || "(no output)" }] };
      },
    );
  }
}

await server.connect(new StdioServerTransport());
