import { h, dot, toast, confirmDialog } from "../ui.js";
import { api } from "../api.js";
import { store, subscribe, load } from "../store.js";
import { getWorkspace, setWorkspace, onWorkspace, SAMPLE_PATH } from "../workspace.js";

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
  const input = h("input", { type: "text", "aria-label": "Workspace folder", placeholder: "~/repos/my-game-workspace", autocomplete: "off", spellcheck: false });
  const render = () => {
    const ws = getWorkspace();
    input.value = ws;
    const use = h("button", { class: "btn primary", type: "submit" }, ws ? "Change" : "Use this folder");
    const sample = h("button", { class: "btn", type: "button", onclick: createSample }, "Create a sample");
    box.replaceChildren(
      h("form", { class: "ws-row", onsubmit: (e) => { e.preventDefault(); setWorkspace(input.value); if (input.value.trim()) toast("Workspace saved"); } },
        h("div", { class: "ws-field" }, h("label", { for: "ws-input" }, "Workspace"), input),
        use, ws ? null : sample),
      ws ? null : h("p", { class: "ws-hint" }, "Pick the folder your game tools work in. No folder yet? Create a sample and look around."));
    input.id = "ws-input";
  };
  async function createSample() {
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

export function overview(main) {
  const ws = workspaceCard();
  const grid = h("div", { class: "grid" });
  const render = () => { grid.replaceChildren(...store.tools.map(card)); main.dataset.rendered = "1"; };
  main.replaceChildren(
    h("h1", null, "Your game tools, in one place."),
    h("p", { class: "lede" }, "Game Context, Game Harness and Game Intelligence. Pick a workspace once, then run anything."),
    ws.box, h("section", { class: "group" }, grid));
  render();
  const off = subscribe(render);
  return () => { off(); ws.off(); };
}
