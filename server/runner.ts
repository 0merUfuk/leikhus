import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { HOME, expand, resolveBin, buildArgs, type Action, type Registry, type Tool } from "./registry.ts";

export type RunStatus = "running" | "ok" | "failed" | "timeout" | "cancelled";
export interface Run {
  id: string; tool: string; action: string; label: string; tier: "read" | "write";
  command: string; startedAt: number; endedAt?: number; status: RunStatus;
  exitCode?: number | null; output: string; truncated: boolean; source: "user" | "health";
}
type Listener = (ev: { t: "out"; d: string } | { t: "end"; run: Run }) => void;

const MAX_OUTPUT = 256 * 1024;
const MAX_STORED = 64 * 1024;
const MAX_CONCURRENT = 4;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

export class Runner {
  runs: Run[] = [];
  private procs = new Map<string, ChildProcess>();
  private listeners = new Map<string, Set<Listener>>();
  private file: string;

  private toolEnv: Record<string, string>;

  constructor(private reg: Registry, dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // Keep Game Intelligence data in Leikhus's own data dir unless the user set it explicitly.
    this.toolEnv = {
      GIS_DATA_DIR: process.env.GIS_DATA_DIR ?? join(dataDir, "gis"),
      GIS_DB_PATH: process.env.GIS_DB_PATH ?? join(dataDir, "gis", "gisbrain.db"),
      PYTHON_DOTENV_DISABLED: "1",
    };
    this.file = join(dataDir, "runs.jsonl");
    if (existsSync(this.file)) {
      const lines = readFileSync(this.file, "utf8").split("\n").filter(Boolean).slice(-300);
      for (const l of lines) try { this.runs.push(JSON.parse(l)); } catch {}
      this.runs.reverse();
    }
  }

  get running() { return this.runs.filter((r) => r.status === "running").length; }

  find(id: string) { return this.runs.find((r) => r.id === id); }

  subscribe(id: string, fn: Listener) {
    let s = this.listeners.get(id); if (!s) this.listeners.set(id, (s = new Set()));
    s.add(fn); return () => s!.delete(fn);
  }

  cancel(id: string) {
    const p = this.procs.get(id); const run = this.find(id);
    if (!p || !run) return false;
    run.status = "cancelled";
    killTree(p);
    return true;
  }

  /** Start an action. Throws on validation errors; resolves once the process is spawned. */
  start(tool: Tool, action: Action, params: Record<string, unknown>, source: "user" | "health" = "user"): Run {
    const bin = resolveBin(tool);
    if (!bin) throw new RunError(`${tool.name} is not installed`, 409);
    if (this.running >= MAX_CONCURRENT) throw new RunError("Too many concurrent runs", 429);
    const args = buildArgs(action, params, this.reg.roots);
    const [exe, ...prefix] = bin;
    const argv = [...prefix, ...args];
    const cwd = tool.repo && existsSync(expand(tool.repo)) ? expand(tool.repo) : HOME;
    const run: Run = {
      id: randomUUID(), tool: tool.id, action: action.id, label: action.label, tier: action.tier, source,
      command: [exe.replace(HOME, "~"), ...argv].map(quote).join(" "),
      startedAt: Date.now(), status: "running", output: "", truncated: false,
    };
    if (source === "user") this.runs.unshift(run);
    let child: ChildProcess;
    try {
      child = spawn(exe, argv, { cwd, env: { ...process.env, ...this.toolEnv, NO_COLOR: "1", TERM: "dumb", CI: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (e) {
      return this.finish(run, "failed", null, `spawn failed: ${(e as Error).message}\n`);
    }
    this.procs.set(run.id, child);
    const timer = setTimeout(() => { if (run.status === "running") { run.status = "timeout"; killTree(child); } }, action.timeoutMs ?? 60_000);
    const onData = (b: Buffer) => this.append(run, b.toString("utf8").replace(ANSI, ""));
    child.stdout!.on("data", onData); child.stderr!.on("data", onData);
    child.on("error", (e) => { clearTimeout(timer); this.finish(run, "failed", null, `\n${e.message}\n`); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const status: RunStatus = run.status === "timeout" || run.status === "cancelled" ? run.status : code === 0 ? "ok" : "failed";
      this.finish(run, status, code);
    });
    return run;
  }

  private append(run: Run, text: string) {
    if (run.truncated) return;
    if (run.output.length + text.length > MAX_OUTPUT) {
      text = text.slice(0, MAX_OUTPUT - run.output.length) + "\n… output truncated";
      run.truncated = true;
    }
    run.output += text;
    this.emit(run.id, { t: "out", d: text });
  }

  private finish(run: Run, status: RunStatus, code: number | null, extra = ""): Run {
    if (run.endedAt) return run;
    if (extra) this.append(run, extra);
    run.status = status; run.exitCode = code; run.endedAt = Date.now();
    this.procs.delete(run.id);
    const stored = { ...run, output: run.output.length > MAX_STORED ? run.output.slice(-MAX_STORED) : run.output };
    if (run.source === "user") {
      try { appendFileSync(this.file, JSON.stringify(stored) + "\n", { mode: 0o600 }); } catch {}
      if (this.runs.length > 300) this.runs.length = 300;
    }
    this.emit(run.id, { t: "end", run });
    this.listeners.delete(run.id);
    return run;
  }

  private emit(id: string, ev: Parameters<Listener>[0]) { this.listeners.get(id)?.forEach((fn) => fn(ev)); }

  /** Run to completion and return the finished run (used for health probes). */
  async exec(tool: Tool, action: Action, source: "user" | "health" = "health"): Promise<Run> {
    const run = this.start(tool, action, {}, source);
    if (run.endedAt) return run;
    return new Promise((res) => { const off = this.subscribe(run.id, (e) => { if (e.t === "end") { off(); res(e.run); } }); });
  }
}

export class RunError extends Error { constructor(m: string, public status = 400) { super(m); } }

function killTree(p: ChildProcess) {
  try { if (p.pid) process.kill(-p.pid, "SIGTERM"); } catch { try { p.kill("SIGTERM"); } catch {} }
  setTimeout(() => { try { if (p.pid) process.kill(-p.pid, "SIGKILL"); } catch {} }, 3000).unref();
}

const quote = (s: string) => (/^[\w@%+=:,./~-]+$/.test(s) ? s : JSON.stringify(s));
