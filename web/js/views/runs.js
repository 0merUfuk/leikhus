import { h, dot, ago, dur, statusState } from "../ui.js";
import { api } from "../api.js";
import { store } from "../store.js";

export function runsView(main) {
  let runs = [], filter = "", timer;
  const body = h("tbody");
  const detail = h("div", { class: "panel term", hidden: true });
  const q = h("input", { type: "search", placeholder: "Filter by tool, action or status", "aria-label": "Filter runs", oninput: (e) => { filter = e.target.value.toLowerCase(); draw(); } });
  const name = (id) => store.tools.find((t) => t.id === id)?.name ?? id;

  async function open(r) {
    const { run } = await api.run(r.id);
    detail.hidden = false;
    detail.replaceChildren(
      h("div", { class: "term-bar" }, dot(statusState(run.status)), h("code", { title: run.command }, run.command), h("span", { class: "chip" }, `${run.status}${run.exitCode != null ? ` · exit ${run.exitCode}` : ""}`)),
      h("pre", { tabindex: "0" }, run.output || "(no output)"));
    detail.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  function draw() {
    const rows = runs.filter((r) => !filter || `${name(r.tool)} ${r.label} ${r.status}`.toLowerCase().includes(filter));
    body.replaceChildren(...rows.map((r) => h("tr", { tabindex: "0", onclick: () => open(r), onkeydown: (e) => e.key === "Enter" && open(r) },
      h("td", null, h("span", { class: "card-head" }, dot(statusState(r.status)), r.status)),
      h("td", null, h("b", null, name(r.tool)), " · ", r.label, r.tier === "write" ? h("span", { class: "chip write spacer" }, "write") : null),
      h("td", { class: "num" }, dur(r.startedAt, r.endedAt)),
      h("td", { class: "num" }, ago(r.startedAt)))));
    empty.hidden = rows.length > 0;
  }
  const empty = h("div", { class: "empty-state" }, "No runs yet. Run an action from any tool and it will appear here.");
  const poll = async () => { try { runs = (await api.runs()).runs; draw(); } catch {} };
  main.replaceChildren(h("h1", null, "Run history"), h("p", { class: "lede" }, "Every action started from this dashboard, with exit code and captured output. Stored locally."),
    h("div", { class: "filters" }, q),
    h("div", { class: "panel" }, h("table", { class: "table" }, h("thead", null, h("tr", null, ...["Status", "Action", "Duration", "Started"].map((t) => h("th", null, t)))), body), empty),
    detail);
  poll(); timer = setInterval(poll, 4000);
  return () => clearInterval(timer);
}
