/** Tiny DOM helpers. All text goes through textContent / text nodes: no innerHTML anywhere. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

export function toast(msg, bad = false) {
  const t = h("div", { class: "toast" + (bad ? " bad" : "") }, msg);
  document.getElementById("toasts").append(t);
  setTimeout(() => t.remove(), 4200);
}

export const dot = (state) => h("span", { class: "dot " + (state ?? ""), "aria-hidden": "true" });

export function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return Math.floor(s) + "s ago";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + "d ago";
}
export const dur = (a, b) => (b ? ((b - a) / 1000).toFixed(b - a < 10000 ? 2 : 1) + "s" : "running");
export const statusState = (s) => (s === "ok" ? "ok" : s === "running" ? "run" : "fail");

/** Confirm dialog for state-changing actions. Resolves true/false. */
export function confirmDialog(title, command) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: "confirm", "aria-labelledby": "cf-t" },
      h("h3", { id: "cf-t" }, title),
      h("p", null, "This action changes state on your machine. Review the command before continuing."),
      h("code", null, command),
      h("div", { class: "row" },
        h("button", { class: "btn", onclick: () => dlg.close("no") }, "Cancel"),
        h("button", { class: "btn warn", autofocus: true, onclick: () => dlg.close("yes") }, "Run")));
    dlg.addEventListener("close", () => { resolve(dlg.returnValue === "yes"); dlg.remove(); });
    document.body.append(dlg); dlg.showModal();
  });
}

/** Readable JSON: collapsible tree built from DOM nodes (no innerHTML). */
export function jsonTree(value, open = true) {
  const scalar = (v) => h("span", { class: "j-" + (v === null ? "null" : typeof v) }, typeof v === "string" ? v : JSON.stringify(v));
  const node = (k, v, depth) => {
    const key = k == null ? null : h("span", { class: "j-key" }, String(k));
    if (v && typeof v === "object") {
      const entries = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
      if (!entries.length) return h("div", { class: "j-row" }, key, h("span", { class: "j-null" }, Array.isArray(v) ? "none" : "empty"));
      return h("details", { class: "j-node", open: depth < 2 && open },
        h("summary", null, key, h("span", { class: "j-count" }, Array.isArray(v) ? `${entries.length} items` : `${entries.length} fields`)),
        h("div", { class: "j-kids" }, ...entries.map(([kk, vv]) => node(kk, vv, depth + 1))));
    }
    return h("div", { class: "j-row" }, key, scalar(v));
  };
  return h("div", { class: "j-tree" }, node(null, value, 0));
}
