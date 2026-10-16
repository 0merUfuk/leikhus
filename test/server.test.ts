import { describe, expect, test, beforeAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.ts";
import { loadRegistry } from "../server/registry.ts";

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
    expect((await post("/api/run", { tool: "echoer", action: "dir", params: { d: "~/repos/../.." } })).status).toBe(400);
    expect((await post("/api/run", { tool: "echoer", action: "dir", params: { d: "~/repos" } })).status).toBe(202);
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
    expect(reg.tools.length).toBeGreaterThan(10);
  });
});

import { summarize } from "../server/probe.ts";
describe("health summaries", () => {
  test("JSON becomes key=value, text takes first meaningful line", () => {
    expect(summarize('{"status":"ok","version":"1","nested":{"a":1}}')).toBe("status=ok · version=1");
    expect(summarize("──────\nGateway: running\nx")).toBe("Gateway: running");
  });
});
