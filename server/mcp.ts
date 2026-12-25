#!/usr/bin/env bun
/**
 * Leikhus MCP server (stdio). Exposes Game Context, Game Harness, Game Intelligence
 * and Relienne (canvas) through the same registry the dashboard uses.
 *
 * Designed for low context usage and safe local performance:
 * - Read-only and non-hidden actions by default; optional tool filtering via LEIKHUS_MCP_TOOLS.
 * - Compact JSON responses and configurable output budget (LEIKHUS_MCP_MAX_CHARS).
 * - Short TTL cache for idempotent read calls (invalidated on any write) and bounded concurrency.
 * - Strict root validation, no shell execution, graceful SIGTERM -> SIGKILL timeout.
 *
 * Env:
 *   LEIKHUS_WORKSPACE      default workspace folder for dir params named root/ws
 *   LEIKHUS_ROOTS          allowed folders (comma list; overrides registry roots)
 *   LEIKHUS_MCP_TOOLS      comma list of tool ids or presets (core, canvas, all)
 *   LEIKHUS_MCP_WRITE=1    also expose write-tier actions (never lock/choose/owner-confirm)
 *   LEIKHUS_MCP_INCLUDE_HIDDEN=1  also expose hidden health-probe actions
 *   LEIKHUS_MCP_MAX_CHARS  response truncation limit in chars (default 64000, max 262144)
 *   LEIKHUS_MCP_CACHE_MS   read-call cache TTL in ms (default 15000; 0 disables)
 *   LEIKHUS_MCP_CONCURRENCY max concurrent CLI subprocesses (default 4)
 *   LEIKHUS_HOME           data folder (default ~/.config/leikhus)
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ParamError, buildArgs, expand, loadRegistry, resolveBin, type Action, type Param, type Tool } from "./registry.ts";
import { syncRelienneToLeikhus } from "./relienne-sync.ts";

const root = resolve(import.meta.dir, "..");
const TIMEOUT_MS = 60_000;
const KILL_GRACE_MS = 2_000;
const HARD_CAP_BYTES = 256 * 1024;
const MAX_CACHE_ENTRIES = 64;

const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const intEnv = (name: string, fallback: number, min: number, max: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
};

const allowWrite = process.env.LEIKHUS_MCP_WRITE === "1";
const includeHidden = process.env.LEIKHUS_MCP_INCLUDE_HIDDEN === "1";
const maxChars = intEnv("LEIKHUS_MCP_MAX_CHARS", 64_000, 1_000, HARD_CAP_BYTES);
const cacheTtlMs = intEnv("LEIKHUS_MCP_CACHE_MS", 15_000, 0, 300_000);
const maxConcurrency = intEnv("LEIKHUS_MCP_CONCURRENCY", 4, 1, 16);
const defaultWorkspace = process.env.LEIKHUS_WORKSPACE ? resolve(expand(process.env.LEIKHUS_WORKSPACE)) : "";
const dataDir = process.env.LEIKHUS_HOME ?? process.env.AITD_HOME ?? join(homedir(), ".config", "leikhus");

const TOOL_PRESETS: Record<string, string[]> = {
  core: ["game-context", "game-harness", "gisbrain"],
  canvas: ["relienne"],
  all: [],
};

function parseToolFilter(raw?: string): Set<string> | null {
  const items = list(raw).map((s) => s.toLowerCase());
  if (!items.length || items.includes("all")) return null;
  const out = new Set<string>();
  for (const item of items) {
    const preset = TOOL_PRESETS[item];
    if (preset?.length) for (const id of preset) out.add(id);
    else out.add(item);
  }
  return out;
}

const toolFilter = parseToolFilter(process.env.LEIKHUS_MCP_TOOLS);
const reg = loadRegistry(process.env.LEIKHUS_REGISTRY ?? join(root, "registry", "tools.json"));
const roots = [...new Set([
  ...(list(process.env.LEIKHUS_ROOTS).length ? list(process.env.LEIKHUS_ROOTS) : reg.roots),
  join(root, ".workspaces"),
  ...(defaultWorkspace ? [defaultWorkspace] : []),
])];

const toolEnv = {
  GIS_DATA_DIR: process.env.GIS_DATA_DIR ?? join(dataDir, "gis"),
  GIS_DB_PATH: process.env.GIS_DB_PATH ?? join(dataDir, "gis", "gisbrain.db"),
  PYTHON_DOTENV_DISABLED: "1",
};

const isWorkspaceParam = (p: Param) => p.type === "dir" && (p.name === "root" || p.name === "ws");
const toolName = (t: Tool, a: Action) => `${t.id}_${a.id}`.replace(/[^a-zA-Z0-9]+/g, "_");

function compactOutput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "(no output)";
  let out = trimmed;
  if (out[0] === "{" || out[0] === "[") {
    try {
      out = JSON.stringify(JSON.parse(out));
    } catch {
      // Keep original text if stdout contains trailing logs or non-JSON content.
    }
  }
  if (out.length > maxChars) {
    return `${out.slice(0, maxChars)}\n...(truncated at ${maxChars} chars; narrow query/limit or set LEIKHUS_MCP_MAX_CHARS)`;
  }
  return out;
}

function buildDescription(t: Tool, a: Action): string {
  const parts = [a.desc ?? `${t.name}: ${a.label}`];
  if (a.tier === "write") parts.push("[write]");
  return parts.join(" ");
}

// Bounded concurrency so parallel MCP calls cannot fork-bomb Python/Swift CLIs.
let activeCount = 0;
const waiters: Array<() => void> = [];
const activeChildren = new Set<ChildProcess>();

function acquire(): Promise<void> {
  if (activeCount < maxConcurrency) {
    activeCount++;
    return Promise.resolve();
  }
  return new Promise((done) => waiters.push(() => { activeCount++; done(); }));
}

function release(): void {
  activeCount--;
  const next = waiters.shift();
  if (next) next();
}

// Small LRU TTL cache for successful read calls; cleared whenever a write runs.
const cache = new Map<string, { expires: number; out: string }>();

function cacheGet(key: string): string | null {
  if (cacheTtlMs <= 0) return null;
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) { cache.delete(key); return null; }
  cache.delete(key);
  cache.set(key, hit); // refresh LRU order
  return hit.out;
}

function cacheSet(key: string, out: string): void {
  if (cacheTtlMs <= 0) return;
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { expires: Date.now() + cacheTtlMs, out });
}

async function run(exe: string, argv: string[], tier: Action["tier"]): Promise<{ code: number | null; out: string }> {
  const key = JSON.stringify([exe, argv]);
  if (tier === "read") {
    const cached = cacheGet(key);
    if (cached !== null) return { code: 0, out: cached };
  } else {
    cache.clear();
  }

  await acquire();
  try {
    const res = await new Promise<{ code: number | null; out: string }>((done) => {
      let out = "";
      let truncated = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const child = spawn(exe, argv, {
        cwd: homedir(),
        env: { ...process.env, ...toolEnv, NO_COLOR: "1", TERM: "dumb", CI: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      activeChildren.add(child);
      const timer = setTimeout(() => {
        out += "\n(timed out)";
        child.kill("SIGTERM");
        killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, KILL_GRACE_MS);
      }, TIMEOUT_MS);
      const finish = (code: number | null, text: string) => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        activeChildren.delete(child);
        done({ code, out: text });
      };
      const take = (b: Buffer) => {
        if (truncated) return;
        out += b.toString("utf8");
        if (out.length > HARD_CAP_BYTES) {
          out = out.slice(0, HARD_CAP_BYTES) + "\n(output truncated)";
          truncated = true;
        }
      };
      child.stdout.on("data", take);
      child.stderr.on("data", take);
      child.on("error", (e) => finish(null, `failed to start: ${e.message}`));
      child.on("close", (code) => finish(code, out));
    });

    const formatted = compactOutput(res.out);
    if (tier === "read" && res.code === 0) cacheSet(key, formatted);
    return { code: res.code, out: formatted };
  } finally {
    release();
  }
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    for (const child of activeChildren) { try { child.kill("SIGTERM"); } catch {} }
    process.exit(0);
  });
}

const server = new McpServer({ name: "leikhus", version: "0.3.0" });

const PROFILE_RE = /^(?!.*\.\.)(?!\/)[A-Za-z0-9._\/-]+\.json$/;
const SESSION_RE = /^[A-Za-z0-9._-]{1,64}$/;

function validatePathInRoots(rawPath: string, label: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 500 || /[\0\r\n]/.test(trimmed)) {
    throw new ParamError(`${label} is invalid`);
  }
  const resolvedRoots = roots.map((r) => resolve(expand(r)));
  const realRoots = resolvedRoots.filter((r) => existsSync(r)).map((r) => realpathSync(r));
  const abs = resolve(expand(trimmed));
  const inResolvedRoots = resolvedRoots.some((r) => abs === r || abs.startsWith(r + sep));
  if (!inResolvedRoots) {
    throw new ParamError(`${label} must be inside ${roots.join(", ")}`);
  }
  if (!existsSync(abs)) {
    throw new ParamError(`${label} not found: ${abs}`);
  }
  const real = realpathSync(abs);
  const inRealRoots = realRoots.some((r) => real === r || real.startsWith(r + sep));
  if (!inRealRoots) {
    throw new ParamError(`${label} escapes allowed roots via symlink: ${abs}`);
  }
  return abs;
}

const resolvedTools: Array<{ id: string; installed: boolean; bin: string | null; filteredOut: boolean }> = [];
let relienneSyncEnabled = false;
for (const tool of reg.tools) {
  const filteredOut = !!(toolFilter && !toolFilter.has(tool.id.toLowerCase()));
  const bin = filteredOut ? null : resolveBin(tool);
  resolvedTools.push({ id: tool.id, installed: !!bin, bin: bin?.[0] ?? null, filteredOut });
  if (filteredOut || !bin) continue;
  if (tool.id === "relienne") relienneSyncEnabled = true;
  for (const action of tool.actions) {
    if (action.hidden && !includeHidden) continue;
    if (action.tier === "write" && !allowWrite) continue;
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const p of action.params ?? []) {
      const desc = isWorkspaceParam(p)
        ? `${p.label} (defaults to workspace)`
        : p.default ? `${p.label} (default: ${p.default})` : p.label;
      const base = z.string().describe(desc);
      shape[p.name] = isWorkspaceParam(p) || !p.required || p.default ? base.optional() : base;
    }
    server.registerTool(
      toolName(tool, action),
      {
        title: `${tool.name}: ${action.label}`,
        description: buildDescription(tool, action),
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
        const res = await run(exe, [...prefix, ...args], action.tier);
        return { isError: res.code !== 0, content: [{ type: "text" as const, text: res.out }] };
      },
    );
  }
}

if (relienneSyncEnabled) {
  server.registerTool(
    "relienne_sync",
    {
      title: "Relienne: Sync Decisions & Propose Needs",
      description:
        "Syncs locked/chosen owner decisions from a Relienne board into .leikhus/relienne-decisions.json and harness-profile.json, and optionally proposes/posts deduplicated Needs You questions for Game Harness gaps. Dry-run by default.",
      inputSchema: {
        board: z.string().describe("Path to .gamecanvas board (or .json board) inside allowed roots"),
        workspace: z.string().optional().describe("Game repo folder (defaults to LEIKHUS_WORKSPACE), inside allowed roots"),
        profile: z.string().optional().describe("Profile filename relative to workspace (default: harness-profile.json)"),
        write: z.boolean().optional().describe("Apply updates to .leikhus/relienne-decisions.json and harness-profile.json (default: false; requires LEIKHUS_MCP_WRITE=1)"),
        propose_needs: z.boolean().optional().describe("Propose deduplicated Needs You questions for Game Harness gaps (default: false)"),
        post_needs: z.boolean().optional().describe("Post deduplicated Needs You questions to the Relienne board (default: false; requires write=true and LEIKHUS_MCP_WRITE=1)"),
        needs: z.array(z.object({
          title: z.string(),
          text: z.string().optional(),
          dimension: z.string().optional(),
          page: z.string().optional(),
        })).optional().describe("Optional explicit Needs You proposals (auto-derived from game-harness coverage when omitted)"),
        session: z.string().optional().describe("Session name for --as attribution when posting Needs You items (default: leikhus-sync)"),
      },
      annotations: { readOnlyHint: !allowWrite, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      const workspaceRaw = input.workspace?.trim() || defaultWorkspace;
      if (!workspaceRaw) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: "workspace is required (pass workspace or set LEIKHUS_WORKSPACE)." }],
        };
      }

      const wantWrite = input.write === true;
      const wantPostNeeds = input.post_needs === true;
      if (wantWrite || wantPostNeeds) {
        if (!allowWrite) {
          return {
            isError: true,
            content: [{
              type: "text" as const,
              text: "Write mode disabled: set LEIKHUS_MCP_WRITE=1 to run relienne_sync with write=true or post_needs=true (omit them for dry-run).",
            }],
          };
        }
        if (wantPostNeeds && !wantWrite) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: "post_needs=true requires write=true." }],
          };
        }
      }

      let validBoard: string;
      let validWorkspace: string;
      try {
        validBoard = validatePathInRoots(input.board, "Board");
        validWorkspace = validatePathInRoots(workspaceRaw, "Workspace");
      } catch (e) {
        if (e instanceof ParamError) {
          return { isError: true, content: [{ type: "text" as const, text: e.message }] };
        }
        throw e;
      }

      if (input.profile !== undefined && !PROFILE_RE.test(input.profile)) {
        return { isError: true, content: [{ type: "text" as const, text: `Invalid profile path: ${input.profile}` }] };
      }
      if (input.session !== undefined && (input.session.startsWith("-") || !SESSION_RE.test(input.session))) {
        return { isError: true, content: [{ type: "text" as const, text: `Invalid session name: ${input.session}` }] };
      }

      if (wantWrite || wantPostNeeds) cache.clear();
      await acquire();
      try {
        const result = syncRelienneToLeikhus({
          boardPath: validBoard,
          repoDir: validWorkspace,
          ...(input.profile !== undefined ? { profileName: input.profile } : {}),
          write: wantWrite,
          proposeNeeds: input.propose_needs === true,
          postNeeds: wantPostNeeds,
          ...(input.needs !== undefined ? { needs: input.needs } : {}),
          ...(input.session !== undefined ? { session: input.session } : {}),
        });
        return { isError: false, content: [{ type: "text" as const, text: compactOutput(JSON.stringify(result)) }] };
      } catch (e) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
        };
      } finally {
        if (wantWrite || wantPostNeeds) cache.clear();
        release();
      }
    },
  );
}

server.registerTool(
  "leikhus_doctor",
  {
    title: "Leikhus: Doctor",
    description: "Reports installed tools, active filters, allowed roots, and runtime limits.",
    inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  async () => {
    const missing = resolvedTools.filter((t) => !t.filteredOut && !t.installed).map((t) => t.id);
    const report = {
      version: "0.3.0",
      mode: allowWrite ? "read+write" : "read-only",
      toolFilter: process.env.LEIKHUS_MCP_TOOLS || "all",
      defaultWorkspace: defaultWorkspace || null,
      roots,
      maxChars,
      cacheTtlMs,
      maxConcurrency,
      tools: resolvedTools,
      hints: missing.length
        ? [`Missing tools: ${missing.join(", ")}. Run scripts/mcp-launch.sh (or bun run setup) for Python tools; install Relienne for canvas.`]
        : [],
    };
    return { isError: false, content: [{ type: "text" as const, text: JSON.stringify(report) }] };
  },
);

await server.connect(new StdioServerTransport());
