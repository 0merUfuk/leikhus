import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { expand, resolveBin, type Registry, type Tool } from "./registry.ts";
import type { Runner } from "./runner.ts";

export interface GitInfo { branch: string; dirty: number; last: string; ago: string }
export interface Health { state: "ok" | "fail" | "none"; line: string; ms: number; at: number }
export interface ToolStatus {
  id: string; kind: "cli" | "repo" | "missing"; installed: boolean; version: string | null; repoPath: string | null; git: GitInfo | null; health: Health;
}

const sh = (cmd: string, args: string[], timeout = 5000) =>
  new Promise<string | null>((res) => execFile(cmd, args, { timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }, (e, out) => res(e ? null : out.trim())));

async function gitInfo(repo: string): Promise<GitInfo | null> {
  if (!existsSync(repo)) return null;
  const [branch, status, last] = await Promise.all([
    sh("git", ["-C", repo, "rev-parse", "--abbrev-ref", "HEAD"]),
    sh("git", ["-C", repo, "status", "--porcelain"]),
    sh("git", ["-C", repo, "log", "-1", "--format=%s%x09%cr"]),
  ]);
  if (branch === null) return null;
  const [subject = "", ago = ""] = (last ?? "").split("\t");
  return { branch, dirty: status ? status.split("\n").length : 0, last: subject.slice(0, 90), ago };
}

/** One-line summary: key=value pairs for JSON output, otherwise the first meaningful line. */
export function summarize(out: string): string {
  const text = out.trim();
  try {
    const j = JSON.parse(text);
    const flat: Record<string, unknown> = { ...j, ...(typeof j.data === "object" && j.data ? j.data : {}) };
    const pairs = Object.entries(flat).filter(([k, v]) => ["string", "number", "boolean"].includes(typeof v) && !/schema|contract/.test(k)).slice(0, 4);
    if (pairs.length) return pairs.map(([k, v]) => `${k}=${v}`).join(" · ");
  } catch {}
  return text.split("\n").map((l) => l.trim()).find((l) => l && !/^[─┌└│┐┘╭╰╮╯\s-]+$/.test(l)) ?? "";
}

const pick = (out: string, re?: string) => (re ? out.match(new RegExp(re, "m"))?.[0].trim() : undefined);

export class Prober {
  private cache = new Map<string, ToolStatus>();
  private inflight: Promise<ToolStatus[]> | null = null;

  constructor(private reg: Registry, private runner: Runner) {}

  snapshot(): ToolStatus[] | null {
    return this.cache.size === this.reg.tools.length ? this.reg.tools.map((t) => this.cache.get(t.id)!) : null;
  }

  refresh(): Promise<ToolStatus[]> {
    return (this.inflight ??= Promise.all(this.reg.tools.map((t) => this.probe(t)))
      .then((all) => { all.forEach((s) => this.cache.set(s.id, s)); return all; })
      .finally(() => { this.inflight = null; }));
  }

  private async probe(t: Tool): Promise<ToolStatus> {
    const bin = resolveBin(t);
    const repoPath = t.repo ? expand(t.repo) : null;
    const git = repoPath ? await gitInfo(repoPath) : null;
    const status: ToolStatus = {
      id: t.id, kind: bin ? "cli" : t.bin ? "missing" : "repo", installed: !!bin, version: null, repoPath, git,
      health: { state: "none", line: bin ? "No health check defined" : t.bin ? "Not installed" : "Repo only (no CLI)", ms: 0, at: Date.now() },
    };
    if (!bin) return status;
    if (t.version) {
      const vAction = { id: "_v", label: "version", args: t.version.args, tier: "read" as const, timeoutMs: 15000 };
      const r = await this.runner.exec(t, vAction);
      const out = r.output.trim();
      const m = t.version.regex ? out.match(new RegExp(t.version.regex)) : out.match(/(\d+\.\d+[\w.+-]*)/);
      status.version = m ? (m[1] ?? m[0]) : null;
    }
    const h = t.actions.find((a) => a.id === t.health);
    if (h) {
      const r = await this.runner.exec(t, { ...h, timeoutMs: Math.min(h.timeoutMs ?? 20000, 20000) });
      status.health = { state: r.status === "ok" ? "ok" : "fail", line: (pick(r.output, t.healthLine) ?? summarize(r.output)).slice(0, 140) || r.status, ms: (r.endedAt ?? Date.now()) - r.startedAt, at: Date.now() };
    }
    return status;
  }
}
