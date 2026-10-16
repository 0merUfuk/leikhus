import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, resolve, sep, extname, basename } from "node:path";
import { cpus, loadavg, totalmem, freemem, hostname } from "node:os";
import { HOME, loadRegistry, ParamError, type Registry } from "./registry.ts";
import { Runner, RunError } from "./runner.ts";
import { Prober } from "./probe.ts";

export interface Options { registryFile: string; dataDir: string; webDir: string; token?: string; roots?: string[]; workspacesDir?: string; allowedHosts?: string[] }
const COOKIE = "leikhus_session";
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".json": "application/json", ".ico": "image/x-icon",
};

export function loadToken(dataDir: string, explicit?: string): string {
  if (explicit) return explicit;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const f = join(dataDir, "token");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  const t = randomBytes(32).toString("hex");
  writeFileSync(f, t + "\n", { mode: 0o600 });
  return t;
}

const sha = (s: string) => createHash("sha256").update(s).digest();
const safeEq = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

export function createApp(opts: Options) {
  const reg: Registry = loadRegistry(opts.registryFile);
  if (opts.roots?.length) reg.roots = opts.roots;
  const extraHosts = new Set((opts.allowedHosts ?? []).map((h) => h.toLowerCase()));
  const workspacesDir = opts.workspacesDir ?? join(resolve(opts.webDir, ".."), ".workspaces");
  const samplePath = join(workspacesDir, "sample");
  // The sample workspace must always be allowed, wherever the repo was cloned.
  reg.roots = [...new Set([...reg.roots, workspacesDir])];
  const token = loadToken(opts.dataDir, opts.token);
  const sessionValue = sha("session:" + token).toString("hex");
  const runner = new Runner(reg, opts.dataDir);
  const prober = new Prober(reg, runner);
  const webRoot = resolve(opts.webDir);
  const fails: number[] = [];

  const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
  const err = (status: number, message: string) => json({ error: message }, status);

  const authed = (req: Request) => {
    const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (bearer && safeEq(bearer, token)) return true;
    const cookie = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
    return !!cookie && safeEq(cookie, sessionValue);
  };

  /** DNS-rebinding + CSRF guard: only loopback Host names, same-origin for state changes. */
  const hostOk = (req: Request) => {
    const host = (req.headers.get("host") ?? "").toLowerCase();
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) || extraHosts.has(host.replace(/:\d+$/, ""));
  };
  const secure = (req: Request) => (process.env.LEIKHUS_FORCE_SECURE === "1" || req.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "");
  const originOk = (req: Request) => {
    const o = req.headers.get("origin"); if (!o) return req.headers.get("sec-fetch-site") !== "cross-site";
    try { return new URL(o).host === req.headers.get("host"); } catch { return false; }
  };

  async function api(req: Request, url: URL): Promise<Response> {
    const p = url.pathname, m = req.method;
    if (p === "/api/login" && m === "POST") {
      const now = Date.now(); while (fails.length && now - fails[0] > 60_000) fails.shift();
      if (fails.length >= 5) return err(429, "Too many attempts. Wait a minute.");
      const body = await req.json().catch(() => ({} as { token?: string }));
      if (typeof body.token !== "string" || !safeEq(body.token.trim(), token)) { fails.push(now); return err(401, "Invalid token"); }
      return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=${sessionValue}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure(req)}` });
    }
    if (p === "/api/logout" && m === "POST") return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure(req)}` });
    if (!authed(req)) return err(401, "Unauthorized");

    if (p === "/api/session" && m === "GET") return json({ ok: true });

    if (p === "/api/tools" && m === "GET") {
      const status = url.searchParams.get("refresh") === "1" ? await prober.refresh() : prober.snapshot() ?? (await prober.refresh());
      const byId = new Map(status.map((s) => [s.id, s]));
      return json({
        groups: reg.groups,
        tools: reg.tools.map((t) => ({
          id: t.id, name: t.name, group: t.group, summary: t.summary, status: byId.get(t.id),
          actions: t.actions.map((a) => ({ id: a.id, label: a.label, cmd: [typeof t.bin === "string" ? t.bin : basename(t.bin?.path ?? t.id), ...a.args].join(" "), desc: a.desc, tier: a.tier, params: a.params ?? [], health: t.health === a.id, hidden: !!a.hidden })),
        })),
      });
    }

    if (p === "/api/config" && m === "GET") return json({ samplePath: samplePath.replace(HOME, "~") });

    if (p === "/api/workspace" && m === "GET") {
      const tool = reg.tools.find((t) => t.id === "game-context");
      const action = tool?.actions.find((a) => a.id === "project");
      if (!tool || !action) return err(404, "Not available");
      try {
        // Quiet read-only run: not added to history.
        const run = runner.start(tool, action, { root: url.searchParams.get("path") ?? "" }, "health");
        for (let i = 0; i < 200 && run.status === "running"; i++) await Bun.sleep(50);
        let data: any = null; try { data = JSON.parse(run.output); } catch { /* not JSON */ }
        const d = data?.data;
        if (run.status !== "ok" || data?.status !== "ok" || !d || d.configured !== true) return json({ ok: false, message: data?.diagnostics?.[0]?.message ?? "This folder is not a game workspace." });
        const n = (x: unknown) => (Array.isArray(x) ? x.length : 0);
        return json({ ok: true, games: n(d.available_games), references: n(d.references), profiles: n(d.profiles), tasks: n(d.tasks), issues: n(d.issues) });
      } catch (e) {
        if (e instanceof ParamError) return err(400, e.message);
        if (e instanceof RunError) return err(e.status, e.message);
        throw e;
      }
    }

    if (p === "/api/system" && m === "GET") {
      const runs = runner.runs.filter((r) => r.source === "user");
      const day = Date.now() - 86_400_000;
      return json({
        host: hostname(), cores: cpus().length, load: loadavg(), memFree: freemem(), memTotal: totalmem(),
        running: runner.running, runs24h: runs.filter((r) => r.startedAt > day).length,
        failed24h: runs.filter((r) => r.startedAt > day && (r.status === "failed" || r.status === "timeout")).length,
      });
    }

    if (p === "/api/run" && m === "POST") {
      const body = await req.json().catch(() => null) as { tool?: string; action?: string; params?: Record<string, unknown>; confirm?: boolean } | null;
      const tool = reg.tools.find((t) => t.id === body?.tool);
      const action = tool?.actions.find((a) => a.id === body?.action);
      if (!tool || !action) return err(404, "Unknown tool or action");
      if (action.tier === "write" && body?.confirm !== true) return err(428, "This action changes state and needs confirmation");
      try {
        const run = runner.start(tool, action, body?.params ?? {});
        return json({ id: run.id }, 202);
      } catch (e) {
        if (e instanceof ParamError) return err(400, e.message);
        if (e instanceof RunError) return err(e.status, e.message);
        throw e;
      }
    }

    if (p === "/api/runs" && m === "GET") {
      const slim = runner.runs.filter((r) => r.source === "user").slice(0, 100).map(({ output, ...r }) => r);
      return json({ runs: slim });
    }

    const rm = p.match(/^\/api\/runs\/([0-9a-f-]{36})(\/stream|\/cancel)?$/);
    if (rm) {
      const run = runner.find(rm[1]);
      if (!run) return err(404, "Run not found");
      if (!rm[2] && m === "GET") return json({ run });
      if (rm[2] === "/cancel" && m === "POST") return runner.cancel(run.id) ? json({ ok: true }) : err(409, "Run is not active");
      if (rm[2] === "/stream" && m === "GET") return stream(req, run.id);
    }
    return err(404, "Not found");
  }

  function stream(req: Request, id: string): Response {
    const enc = new TextEncoder();
    let off: (() => void) | undefined, hb: ReturnType<typeof setInterval>;
    const body = new ReadableStream({
      start(ctl) {
        const send = (o: unknown) => { try { ctl.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`)); } catch {} };
        const run = runner.find(id)!;
        send({ t: "out", d: run.output });
        if (run.endedAt) { send({ t: "end", run }); ctl.close(); return; }
        off = runner.subscribe(id, (ev) => { send(ev); if (ev.t === "end") { clearInterval(hb); try { ctl.close(); } catch {} } });
        hb = setInterval(() => { try { ctl.enqueue(enc.encode(": ping\n\n")); } catch {} }, 10_000);
        req.signal.addEventListener("abort", () => { off?.(); clearInterval(hb); });
      },
      cancel() { off?.(); clearInterval(hb); },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" } });
  }

  function serveStatic(url: URL): Response {
    const rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const file = resolve(webRoot, "." + rel);
    if (!file.startsWith(webRoot + sep) || rel.includes("\0")) return new Response("Not found", { status: 404 });
    try {
      if (!statSync(file).isFile()) throw 0;
    } catch { return new Response("Not found", { status: 404 }); }
    const hashed = extname(file) === ".webp";
    return new Response(Bun.file(file), { headers: { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": hashed ? "public, max-age=86400" : "no-cache" } });
  }

  const SEC: Record<string, string> = {
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin",
  };

  async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    let res: Response;
    try {
      if (!hostOk(req)) res = new Response("Forbidden host", { status: 403 });
      else if (url.pathname.startsWith("/api/")) {
        res = req.method !== "GET" && !originOk(req) ? err(403, "Cross-origin request blocked") : await api(req, url);
      } else if (req.method !== "GET" && req.method !== "HEAD") res = new Response("Method not allowed", { status: 405 });
      else res = serveStatic(url);
    } catch (e) {
      console.error("[error]", e);
      res = err(500, "Internal error");
    }
    for (const [k, v] of Object.entries(SEC)) res.headers.set(k, v);
    return res;
  }

  return { fetch, token, runner, prober, reg };
}
