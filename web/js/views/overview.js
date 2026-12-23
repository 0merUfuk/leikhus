import { h, dot, toast, confirmDialog, ago, statusState } from "../ui.js";
import { api } from "../api.js";
import { store, subscribe, load } from "../store.js";
import { getWorkspace, setWorkspace, onWorkspace } from "../workspace.js";

const notSetUp = (s) => /not initialized/i.test(s.health.line);
const healthState = (s) => (notSetUp(s) ? "" : s.health.state === "ok" ? "ok" : s.health.state === "fail" ? "fail" : "");
const line = (s) => (notSetUp(s) ? "Not set up yet. Open it and set up the knowledge base." : s.health.line);

function card(t) {
  const s = t.status;
  return h("a", { class: "card", href: "#/tool/" + t.id, "aria-label": `${t.name}: ${line(s)}` },
    h("div", { class: "card-head" }, dot(healthState(s)), h("strong", null, t.name), s.version ? h("span", { class: "chip spacer" }, "v" + s.version) : null),
    h("p", null, t.summary),
    h("div", { class: "health" }, line(s)));
}

function workspaceCard() {
  const box = h("section", { class: "panel ws" });
  const input = h("input", { type: "text", "aria-label": "Workspace folder", placeholder: "~/Repositories/my-game-workspace", autocomplete: "off", spellcheck: false });
  const render = () => {
    const ws = getWorkspace();
    input.value = ws;
    const use = h("button", { class: "btn primary", type: "submit" }, ws ? "Change" : "Use this folder");
    const sample = h("button", { class: "btn", type: "button", onclick: createSample }, "Create a sample");
    box.replaceChildren(
      h("form", { class: "ws-row", onsubmit: (e) => { e.preventDefault(); setWorkspace(input.value); if (input.value.trim()) toast("Workspace saved"); } },
        h("div", { class: "ws-field" }, h("label", { for: "ws-input" }, "Workspace"), input),
        use, ws ? null : sample),
      ...(ws ? [] : [h("p", { class: "ws-hint" }, "Pick the folder your game tools work in. No folder yet? Create a sample and look around.")]));
    input.id = "ws-input";
  };
  async function createSample() {
    const { samplePath: SAMPLE_PATH } = await api.config();
    if (!(await confirmDialog("Create a sample workspace", `game-context example --workspace-root ${SAMPLE_PATH}`))) return;
    try {
      const { id } = await api.start("game-context", "example", { root: SAMPLE_PATH }, true);
      for (let i = 0; i < 60; i++) {
        const { run } = await api.run(id);
        if (run.status !== "running") { if (run.status !== "ok") throw new Error("Could not create the sample"); break; }
        await new Promise((r) => setTimeout(r, 250));
      }
      setWorkspace(SAMPLE_PATH); toast("Sample workspace ready");
    } catch (e) {
      if (/already exists/i.test(e.message)) { setWorkspace(SAMPLE_PATH); toast("Using the existing sample"); }
      else toast(e.message, true);
    }
  }
  render();
  return { box, off: onWorkspace(render) };
}

function summaryTiles() {
  const box = h("div", { class: "stats" });
  const draw = async () => {
    const path = getWorkspace();
    if (!path) { box.replaceChildren(); return; }
    try {
      const w = await api.workspace(path);
      const stat = (n, label) => h("div", { class: "stat" }, h("b", null, String(n)), h("span", null, label));
      box.replaceChildren(...(w.ok ? [stat(w.games, "games"), stat(w.references, "references"), stat(w.tasks, "tasks"), stat(w.issues, w.issues === 1 ? "issue" : "issues")] : [h("p", { class: "ws-hint" }, w.message)]));
    } catch (e) { box.replaceChildren(h("p", { class: "ws-hint" }, e.message)); }
  };
  draw();
  return { box, off: onWorkspace(draw) };
}

function recentRuns() {
  const box = h("section", { class: "group" });
  api.runs().then(({ runs }) => {
    if (!runs.length) return;
    box.replaceChildren(h("h2", null, "Recent runs"),
      h("div", { class: "panel" }, ...runs.slice(0, 5).map((r) => h("a", { class: "recent", href: "#/runs" },
        dot(statusState(r.status)), h("span", null, r.label), h("span", { class: "chip" }, r.tool), h("span", { class: "spacer count" }, ago(r.startedAt))))));
  }).catch(() => {});
  return box;
}

export function overview(main) {
  const ws = workspaceCard();
  const sum = summaryTiles();
  const grid = h("div", { class: "grid" });
  const render = () => { grid.replaceChildren(...store.tools.map(card)); main.dataset.rendered = "1"; };
  main.replaceChildren(
    h("h1", null, "Your game tools, in one place."),
    h("p", { class: "lede" }, "Game Context, Game Harness and Game Intelligence. Pick a workspace once, then run anything."),
    ws.box, sum.box, h("section", { class: "group" }, grid), recentRuns());
  render();
  const off = subscribe(render);
  return () => { off(); ws.off(); sum.off(); };
}
