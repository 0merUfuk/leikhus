import { h, dot } from "../ui.js";
import { store, subscribe } from "../store.js";

const healthState = (s) => (s.kind !== "cli" ? "" : s.health.state === "ok" ? "ok" : s.health.state === "fail" ? "fail" : "");

function card(t) {
  const s = t.status;
  const meta = [s.version && "v" + s.version, s.git && `${s.git.branch}${s.git.dirty ? ` ±${s.git.dirty}` : ""}`, s.git && s.git.ago].filter(Boolean);
  return h("a", { class: "card", href: "#/tool/" + t.id, "aria-label": `${t.name}: ${s.health.line}` },
    h("div", { class: "card-head" }, dot(healthState(s)), h("strong", null, t.name),
      h("span", { class: "chip spacer" }, t.actions.length ? `${t.actions.length} actions` : "no actions")),
    h("p", null, t.summary),
    h("div", { class: "health" }, s.health.line),
    h("div", { class: "meta" }, ...meta.map((m) => h("span", null, m))));
}

export function overview(main) {
  const render = () => {
    const tools = store.tools, s = store.system;
    const clis = tools.filter((t) => t.status.kind !== "repo");
    const installed = clis.filter((t) => t.status.installed);
    const ok = tools.filter((t) => t.status.health.state === "ok").length;
    const fail = tools.filter((t) => t.status.health.state === "fail");
    const stat = (n, label) => h("div", { class: "stat" }, h("b", null, String(n)), h("span", null, label));
    main.replaceChildren(
      h("h1", null, "Everything you run, in one place."),
      h("p", { class: "lede" }, "Live status from your installed CLIs and repositories. Every number and button here is backed by a real command on this machine."),
      h("div", { class: "stats" },
        stat(`${installed.length}/${clis.length}`, "CLIs installed"),
        stat(ok, "passing health checks"),
        stat(fail.length, fail.length ? "failing: " + fail.map((t) => t.name).join(", ") : "failing"),
        stat(s?.running ?? 0, "running now"),
        stat(s?.runs24h ?? 0, `runs in 24h${s?.failed24h ? ` · ${s.failed24h} failed` : ""}`)),
      ...Object.entries(store.groups).map(([gid, label]) => {
        const list = tools.filter((t) => t.group === gid);
        return list.length ? h("section", { class: "group" }, h("h2", null, label), h("div", { class: "grid" }, ...list.map(card))) : null;
      }));
    main.dataset.rendered = "1";
  };
  render();
  return subscribe(render);
}
