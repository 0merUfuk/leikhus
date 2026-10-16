import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";

const lstatOrNull = (p: string) => { try { return lstatSync(p); } catch { return null; } };

export type Tier = "read" | "write";
export interface Param { name: string; label: string; type: "text" | "dir" | "newdir"; required?: boolean; placeholder?: string; pattern?: string; default?: string; json?: boolean }
export interface Action { id: string; label: string; args: string[]; tier: Tier; desc?: string; params?: Param[]; timeoutMs?: number; hidden?: boolean }
export interface BinSpec { path?: string; prefix?: string[] }
export interface Tool {
  id: string; name: string; group: string; summary: string;
  bin?: string | BinSpec; repo?: string;
  version?: { args: string[]; regex?: string };
  health?: string; healthLine?: string; actions: Action[];
}
export interface Registry { roots: string[]; groups: Record<string, string>; tools: Tool[] }

export const HOME = homedir();
export const expand = (p: string) => (p === "~" ? HOME : p.startsWith("~/") ? join(HOME, p.slice(2)) : p);

/** Tools installed by scripts/setup.sh live in <repo>/.tools/bin and win over anything else on PATH. */
const LOCAL_TOOLS_BIN = join(import.meta.dir, "..", ".tools", "bin");
const EXTRA_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", join(HOME, ".local/bin"), join(HOME, ".genmedia/bin"), "/usr/bin", "/bin"];

export function loadRegistry(file: string): Registry {
  const reg = JSON.parse(readFileSync(file, "utf8")) as Registry;
  const ids = new Set<string>();
  for (const t of reg.tools) {
    if (!/^[a-z0-9-]+$/.test(t.id)) throw new Error(`bad tool id: ${t.id}`);
    if (ids.has(t.id)) throw new Error(`duplicate tool id: ${t.id}`);
    ids.add(t.id);
    if (!reg.groups[t.group]) throw new Error(`${t.id}: unknown group ${t.group}`);
    const aids = new Set<string>();
    for (const a of t.actions) {
      if (aids.has(a.id)) throw new Error(`${t.id}: duplicate action ${a.id}`);
      aids.add(a.id);
      if (a.tier !== "read" && a.tier !== "write") throw new Error(`${t.id}/${a.id}: bad tier`);
      const tokens = a.args.flatMap((s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
      const names = new Set((a.params ?? []).map((p) => p.name));
      for (const tk of tokens) if (!names.has(tk)) throw new Error(`${t.id}/${a.id}: undeclared param {${tk}}`);
    }
    if (t.health && !t.actions.some((a) => a.id === t.health && a.tier === "read" && !a.params?.length))
      throw new Error(`${t.id}: health must reference a parameterless read action`);
  }
  return reg;
}

/** Resolve the executable argv prefix for a tool, or null if not installed. */
export function resolveBin(t: Tool): string[] | null {
  if (!t.bin) return null;
  const spec: BinSpec = typeof t.bin === "string" ? { path: t.bin } : t.bin;
  if (!spec.path) return null;
  let exe: string | null = null;
  if (spec.path.includes("/") || spec.path.startsWith("~")) {
    const p = expand(spec.path);
    exe = isExecutable(p) ? p : null;
  } else {
    const dirs = [LOCAL_TOOLS_BIN, ...(process.env.PATH ?? "").split(":"), ...EXTRA_BIN_DIRS];
    for (const d of dirs) { const p = join(d, spec.path); if (d && isExecutable(p)) { exe = p; break; } }
  }
  if (!exe) return null;
  const prefix = (spec.prefix ?? []).map(expand);
  for (const p of prefix) if (p.startsWith("/") && !existsSync(p)) return null;
  return [exe, ...prefix];
}

function isExecutable(p: string): boolean {
  try { const s = statSync(p); return s.isFile() && (s.mode & 0o111) !== 0; } catch { return false; }
}

export class ParamError extends Error {}

/** Validate user params and substitute into argv. Every value stays one argv element; no shell is ever involved. */
export function buildArgs(a: Action, input: Record<string, unknown>, roots: string[]): string[] {
  const vals: Record<string, string> = {};
  for (const p of a.params ?? []) {
    const raw = input?.[p.name];
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) { if (p.required) throw new ParamError(`${p.label} is required`); vals[p.name] = ""; continue; }
    if (v.length > (p.json ? 2000 : 500) || /[\0\r\n]/.test(v)) throw new ParamError(`${p.label} is invalid`);
    if (p.type === "dir" || p.type === "newdir") {
      const abs = resolve(expand(v));
      const ok = roots.map((r) => resolve(expand(r))).some((r) => abs === r || abs.startsWith(r + sep));
      if (!ok) throw new ParamError(`${p.label} must be inside ${roots.join(", ")}`);
      if (p.type === "dir") {
        let isDir = false; try { isDir = statSync(abs).isDirectory(); } catch {}
        if (!isDir) throw new ParamError(`${p.label} is not a directory`);
      } else {
        // Fresh path only: never overwrite, parent must exist, no symlinked ancestor.
        if (existsSync(abs) || lstatOrNull(abs)) throw new ParamError(`${p.label} already exists`);
        let parent = dirname(abs);
        let parentOk = false; try { parentOk = statSync(parent).isDirectory() && realpathSync(parent) === parent; } catch {}
        if (!parentOk) throw new ParamError(`${p.label}: parent must be an existing real directory`);
      }
      vals[p.name] = abs;
    } else {
      if (p.json) {
        // Free text that lands inside a JSON request: escaped, so it can never add or change fields.
        vals[p.name] = JSON.stringify(v).slice(1, -1);
        continue;
      }
      if (v.startsWith("-")) throw new ParamError(`${p.label} must not start with "-"`);
      if (p.pattern && !new RegExp(p.pattern).test(v)) throw new ParamError(`${p.label} is invalid`);
      vals[p.name] = v;
    }
  }
  return a.args.map((s) => s.replace(/\{(\w+)\}/g, (_, k) => vals[k] ?? ""));
}
