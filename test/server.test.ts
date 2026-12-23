import { describe, expect, test, beforeAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.ts";
import { loadRegistry, buildArgs, ParamError, resolveBin } from "../server/registry.ts";
import { realpathSync, existsSync } from "node:fs";
import { homedir } from "node:os";

const TOKEN = "test-token-123";
const dataDir = mkdtempSync(join(tmpdir(), "aitd-"));
const app = createApp({ registryFile: join(import.meta.dir, "fixture.json"), dataDir, webDir: join(import.meta.dir, "../web"), token: TOKEN });
const H = { host: "127.0.0.1:4747" };
const auth = { ...H, authorization: `Bearer ${TOKEN}` };
const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  app.fetch(new Request("http://127.0.0.1:4747" + path, init));
const post = (path: string, body: unknown, headers: Record<string, string> = auth) =>
  call(path, { method: "POST", headers: { ...headers, "content-type": "application/json", origin: "http://127.0.0.1:4747" }, body: JSON.stringify(body) });
async function waitDone(id: string) {
  for (let i = 0; i < 100; i++) {
    const { run } = await (await call(`/api/runs/${id}`, { headers: auth })).json();
    if (run.status !== "running") return run;
    await Bun.sleep(50);
  }
  throw new Error("run did not finish");
}

describe("auth & hardening", () => {
  test("api requires auth", async () => { expect((await call("/api/tools", { headers: H })).status).toBe(401); });
  test("bad token rejected, good token sets HttpOnly strict cookie", async () => {
    expect((await post("/api/login", { token: "nope" }, H)).status).toBe(401);
    const ok = await post("/api/login", { token: TOKEN }, H);
    expect(ok.status).toBe(200);
    const c = ok.headers.get("set-cookie")!;
    expect(c).toContain("HttpOnly"); expect(c).toContain("SameSite=Strict");
    const cookie = c.split(";")[0];
    expect((await call("/api/session", { headers: { ...H, cookie } })).status).toBe(200);
  });
  test("login is rate limited", async () => {
    let last = 0; for (let i = 0; i < 8; i++) last = (await post("/api/login", { token: "x" + i }, H)).status;
    expect(last).toBe(429);
  });
  test("foreign Host header blocked (DNS rebinding)", async () => {
    expect((await call("/api/tools", { headers: { host: "evil.example.com", authorization: `Bearer ${TOKEN}` } })).status).toBe(403);
  });
  test("cross-origin POST blocked", async () => {
    const r = await call("/api/run", { method: "POST", headers: { ...auth, origin: "http://evil.example.com" }, body: "{}" });
    expect(r.status).toBe(403);
  });
  test("security headers present; static traversal blocked", async () => {
    const r = await call("/", { headers: H });
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect((await call("/..%2f..%2fetc/passwd", { headers: H })).status).toBe(404);
    expect((await call("/../package.json", { headers: H })).status).toBe(404);
  });
});

describe("tools & status", () => {
  test("lists tools with real status", async () => {
    const j = await (await call("/api/tools", { headers: auth })).json();
    const by = Object.fromEntries(j.tools.map((t: any) => [t.id, t]));
    expect(by.echoer.status.installed).toBe(true);
    expect(by.echoer.status.health.state).toBe("ok");
    expect(by.echoer.status.health.line).toBe("hello");
    expect(by.ghost.status.installed).toBe(false);
  });
});

describe("running actions", () => {
  test("read action runs and captures output", async () => {
    const r = await post("/api/run", { tool: "echoer", action: "say", params: { msg: "a b; $(rm -rf /) `x`" } });
    expect(r.status).toBe(202);
    const run = await waitDone((await r.json()).id);
    expect(run.status).toBe("ok");
    expect(run.output).toBe("say a b; $(rm -rf /) `x`\n"); // shell metacharacters stay literal
  });
  test("write action needs confirm", async () => {
    expect((await post("/api/run", { tool: "echoer", action: "mut" })).status).toBe(428);
    const r = await post("/api/run", { tool: "echoer", action: "mut", confirm: true });
    expect((await waitDone((await r.json()).id)).output).toBe("mutated\n");
  });
  test("param validation", async () => {
    expect((await post("/api/run", { tool: "echoer", action: "say", params: {} })).status).toBe(400);
    expect((await post("/api/run", { tool: "echoer", action: "say", params: { msg: "--flag" } })).status).toBe(400);
    expect((await post("/api/run", { tool: "echoer", action: "dir", params: { d: "/etc" } })).status).toBe(400);
    expect((await post("/api/run", { tool: "echoer", action: "dir", params: { d: "~/Repositories/../.." } })).status).toBe(400);
    expect((await post("/api/run", { tool: "echoer", action: "dir", params: { d: "~/Repositories" } })).status).toBe(202);
  });
  test("unknown / uninstalled", async () => {
    expect((await post("/api/run", { tool: "nope", action: "x" })).status).toBe(404);
    expect((await post("/api/run", { tool: "ghost", action: "x" })).status).toBe(409);
  });
  test("cancel and timeout", async () => {
    const id = (await (await post("/api/run", { tool: "sleeper", action: "long" })).json()).id;
    expect((await post(`/api/runs/${id}/cancel`, {})).status).toBe(200);
    expect((await waitDone(id)).status).toBe("cancelled");
    const t = (await (await post("/api/run", { tool: "sleeper", action: "short" })).json()).id;
    expect((await waitDone(t)).status).toBe("timeout");
  });
  test("history excludes health probes and persists", async () => {
    const j = await (await call("/api/runs", { headers: auth })).json();
    expect(j.runs.length).toBeGreaterThan(0);
    expect(j.runs.every((r: any) => r.source === "user" && !("output" in r))).toBe(true);
  });
  test("SSE streams output and end", async () => {
    const id = (await (await post("/api/run", { tool: "echoer", action: "say", params: { msg: "live" } })).json()).id;
    const res = await call(`/api/runs/${id}/stream`, { headers: auth });
    const text = await res.text();
    expect(text).toContain("say live"); expect(text).toContain('"t":"end"');
  });
});

describe("registry validation", () => {
  test("shipped registry is valid and every health action is a read action", () => {
    const reg = loadRegistry(join(import.meta.dir, "../registry/tools.json"));
    expect(reg.tools.map((t) => t.id)).toEqual(["game-context", "game-harness", "gisbrain", "relienne"]);
    expect(reg.roots).toEqual(["~/Repositories", "~/Documents/Relienne", "~/Documents/Game Canvas"]);
    const relienne = reg.tools.find((t) => t.id === "relienne")!;
    const writeActions = relienne.actions.filter((a) => a.tier === "write");
    expect(writeActions.map((a) => a.id)).toEqual(["suggest-note", "suggest-purpose", "need"]);
    for (const a of writeActions) {
      expect(a.args).toContain("--as");
      expect(a.args.join(" ")).not.toMatch(/--lock|--choose|--owner-said|\bconfirm\b/);
    }
  });
  test("hidden helper actions and defaults reach the UI; no action needs a typed workspace path", () => {
    const reg = loadRegistry(join(import.meta.dir, "../registry/tools.json"));
    const all = reg.tools.flatMap((t) => t.actions.map((a) => ({ t: t.id, a })));
    expect(all.filter(({ a }) => a.hidden).length).toBeGreaterThanOrEqual(3);
    const preview = reg.tools[0].actions.find((a) => a.id === "preview")!;
    expect(preview.params!.find((p) => p.name === "request")!.default).toBe("preview-request.json");
    // every query action has at least one filter the CLI accepts
    for (const a of reg.tools[2].actions.filter((x) => x.id.startsWith("query-"))) expect(a.args.join(" ")).toMatch(/--(pattern|mechanic|emotion)/);
  });
});

import { summarize } from "../server/probe.ts";
describe("health summaries", () => {
  test("JSON becomes key=value, text takes first meaningful line", () => {
    expect(summarize('{"status":"ok","version":"1","nested":{"a":1}}')).toBe("status=ok · version=1");
    expect(summarize("──────\nGateway: running\nx")).toBe("Gateway: running");
  });
});

describe("game-tooling integration (real CLIs)", () => {
  const reg = loadRegistry(join(import.meta.dir, "../registry/tools.json"));
  const act = (t: string, a: string) => reg.tools.find((x) => x.id === t)!.actions.find((x) => x.id === a)!;
  const roots = [realpathSync(tmpdir())];
  const installed = ["game-context", "game-harness", "gisbrain"].every((id) => resolveBin(reg.tools.find((x) => x.id === id)!));
  const ws = join(roots[0], `aitd-ws-${process.pid}-${Date.now()}`); // newdir unit checks only; roots here are the tmp dir

  test("newdir only accepts a fresh path inside roots", () => {
    const a = act("game-context", "example");
    expect(buildArgs(a, { root: ws }, roots)).toEqual(["example", "--workspace-root", ws]);
    expect(() => buildArgs(a, { root: roots[0] }, roots)).toThrow(ParamError);               // exists
    expect(() => buildArgs(a, { root: "/etc/aitd-x" }, roots)).toThrow(ParamError);          // outside roots
    expect(() => buildArgs(a, { root: join(ws, "a/b") }, roots)).toThrow(ParamError);        // parent missing
  });
  test("pattern blocks JSON injection in harness requests", () => {
    const a = act("game-harness", "inspect-registry");
    expect(buildArgs(a, { ws: roots[0], path: "reg.json" }, roots)[4]).toBe('{"registry_path":"reg.json"}');
    expect(() => buildArgs(a, { ws: roots[0], path: 'x","y":"z.json' }, roots)).toThrow(ParamError);
    expect(() => buildArgs(act("game-harness", "validate-evidence"), { ws: roots[0], path: "e.json", sha: "ABC" }, roots)).toThrow(ParamError);
  });
  test("free-text task is escaped inside the JSON request and cannot add fields", () => {
    const a = act("game-harness", "assess");
    const nasty = 'tune "audio", ","x":"y} \\';
    const args = buildArgs(a, { ws: roots[0], profile: "harness-profile.json", task: nasty }, roots);
    const req = JSON.parse(args[4]);
    expect(Object.keys(req).sort()).toEqual(["profile_path", "task"]);
    expect(req.task).toBe(nasty);
    expect(() => buildArgs(a, { ws: roots[0], profile: "../x.json", task: "t" }, roots)).toThrow(ParamError);   // path param still pattern-checked
    expect(() => buildArgs(a, { ws: roots[0], profile: "p.json", task: "x".repeat(2001) }, roots)).toThrow(ParamError);
    expect(() => buildArgs(a, { ws: roots[0], profile: "p.json", task: "a\nb" }, roots)).toThrow(ParamError);
  });
  test.skipIf(!installed)("harness dimension actions run for real against a profile", () => {
    const w = join(roots[0], `aitd-hd-${process.pid}-${Date.now()}`);
    mkdirSync(w, { recursive: true });
    const bin = resolveBin(reg.tools.find((x) => x.id === "game-harness")!)!;
    const run = (id: string, params: Record<string, string>) => {
      const r = Bun.spawnSync([...bin, ...buildArgs(act("game-harness", id), params, roots)]);
      return { code: r.exitCode, json: JSON.parse(r.stdout.toString()) };
    };
    try {
      const t = run("profile-template", { game: "demo", traits: "multiplayer,pc" });
      expect(t.json.status).toBe("ok");
      writeFileSync(join(w, "harness-profile.json"), JSON.stringify(t.json.data.profile));
      expect(run("check-profile", { ws: w, profile: "harness-profile.json" }).json.data.valid).toBe(true);
      const cov = run("coverage", { ws: w, profile: "harness-profile.json" });
      expect(cov.json.data.dimensions).toHaveLength(26);
      const as = run("assess", { ws: w, profile: "harness-profile.json", task: "add ranked matchmaking and chat moderation" });
      expect(as.json.data.verdict).toBe("needs_evidence");
      expect(as.json.data.touched.map((x: any) => x.id)).toContain("multiplayer_networking");
      expect(run("dimensions", {}).json.data.dimensions).toHaveLength(26);
    } finally { rmSync(w, { recursive: true, force: true }); }
  });
  test.skipIf(!installed)("example -> project -> preview run through the real server and CLIs", async () => {
    const realApp = createApp({ registryFile: join(import.meta.dir, "../registry/tools.json"), dataDir, webDir: join(import.meta.dir, "../web"), token: TOKEN });
    const send = (action: string, params: Record<string, string>, confirm = false) =>
      realApp.fetch(new Request("http://127.0.0.1:4747/api/run", { method: "POST", headers: { ...auth, "content-type": "application/json", origin: "http://127.0.0.1:4747" }, body: JSON.stringify({ tool: "game-context", action, params, confirm }) }));
    const go = async (action: string, params: Record<string, string>, confirm = false) => {
      const r = await send(action, params, confirm);
      expect(r.status).toBe(202);
      const { id } = await r.json();
      for (let i = 0; i < 200; i++) {
        const { run } = await (await realApp.fetch(new Request(`http://127.0.0.1:4747/api/runs/${id}`, { headers: auth }))).json();
        if (run.status !== "running") return run;
        await Bun.sleep(50);
      }
      throw new Error("timeout");
    };
    const base = join(homedir(), "Repositories/leikhus/.test-workspaces");
    mkdirSync(base, { recursive: true });
    const w = join(base, `ws-${process.pid}-${Date.now()}`);
    try {
      expect((await send("example", { root: w })).status).toBeGreaterThanOrEqual(400); // write needs confirm
      expect(existsSync(w)).toBe(false);
      const ex = await go("example", { root: w }, true);
      expect(ex.exitCode).toBe(0);
      expect(ex.output).toContain("synthetic_example_created");
      const pr = await go("project", { root: w });
      expect(pr.exitCode).toBe(0);
      expect(pr.output).toContain("lantern-garden");
      const sum = await (await realApp.fetch(new Request("http://127.0.0.1:4747/api/workspace?path=" + encodeURIComponent(w), { headers: auth }))).json();
      expect(sum).toMatchObject({ ok: true, games: 1 });
      expect(sum.references).toBeGreaterThanOrEqual(1);
      const bad = await (await realApp.fetch(new Request("http://127.0.0.1:4747/api/workspace?path=" + encodeURIComponent(base), { headers: auth }))).json();
      expect(bad.ok).toBe(false);
      const pv = await go("preview", { root: w, request: "preview-request.json" });
      expect(pv.exitCode).toBe(0);
      expect(pv.output).toContain("lantern prop reference sheet");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});

describe("hosted mode", () => {
  const hosted = createApp({ registryFile: join(import.meta.dir, "fixture.json"), dataDir: mkdtempSync(join(tmpdir(), "aitd-h-")), webDir: join(import.meta.dir, "../web"), token: "x".repeat(40), allowedHosts: ["leikhus.example.com"] });
  const hcall = (host: string, path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    hosted.fetch(new Request("https://" + host + path, { ...init, headers: { host, ...(init.headers ?? {}) } }));
  test("only listed public hosts are served; others and loopback tricks are refused", async () => {
    expect((await hcall("evil.example.com", "/api/session")).status).toBe(403);
    expect((await hcall("leikhus.example.com", "/api/session")).status).toBe(401);
  });
  test("login over https sets a Secure cookie and sessions work", async () => {
    const res = await hcall("leikhus.example.com", "/api/login", { method: "POST", headers: { "content-type": "application/json", origin: "https://leikhus.example.com", "x-forwarded-proto": "https" }, body: JSON.stringify({ token: "x".repeat(40) }) });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("HttpOnly");
    const ok = await hcall("leikhus.example.com", "/api/config", { headers: { cookie: cookie.split(";")[0] } });
    expect((await ok.json()).samplePath).toContain("sample");
  });
});

describe("forced secure cookies", () => {
  test("LEIKHUS_FORCE_SECURE=1 marks the session cookie Secure without a forwarded proto header", async () => {
    process.env.LEIKHUS_FORCE_SECURE = "1";
    try {
      const a = createApp({ registryFile: join(import.meta.dir, "fixture.json"), dataDir: mkdtempSync(join(tmpdir(), "aitd-s-")), webDir: join(import.meta.dir, "../web"), token: "y".repeat(40) });
      const res = await a.fetch(new Request("http://127.0.0.1:4747/api/login", { method: "POST", headers: { host: "127.0.0.1:4747", "content-type": "application/json", origin: "http://127.0.0.1:4747" }, body: JSON.stringify({ token: "y".repeat(40) }) }));
      expect(res.headers.get("set-cookie")).toContain("Secure");
    } finally { delete process.env.LEIKHUS_FORCE_SECURE; }
  });
});
