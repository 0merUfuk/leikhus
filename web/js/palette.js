import { h } from "./ui.js";
import { store } from "./store.js";

export function openPalette() {
  if (document.querySelector("dialog.palette")) return;
  const items = store.tools.flatMap((t) => [
    { label: t.name, hint: "tool", href: "#/tool/" + t.id, hay: `${t.name} ${t.summary}` },
    ...t.actions.filter((a) => !a.hidden).map((a) => ({ label: `${t.name} → ${a.label}`, hint: a.tier === "write" ? "changes files" : "run", href: `#/tool/${t.id}/${a.id}`, hay: `${t.name} ${a.label} ${a.desc ?? ""}` })),
  ]).concat([{ label: "Overview", hint: "page", href: "#/", hay: "overview home" }, { label: "Run history", hint: "page", href: "#/runs", hay: "runs history" }]);
  let sel = 0, shown = items;
  const list = h("ul", { role: "listbox", id: "pal-list" });
  const input = h("input", { type: "text", placeholder: "Jump to a tool or run an action…", role: "combobox", "aria-expanded": "true", "aria-controls": "pal-list", autocomplete: "off", spellcheck: false });
  const dlg = h("dialog", { class: "palette", "aria-label": "Command palette" }, input, list);
  const go = (it) => { dlg.close(); location.hash = it.href; if (location.hash === it.href) window.dispatchEvent(new Event("hashchange")); };
  const draw = () => {
    list.replaceChildren(...shown.slice(0, 40).map((it, i) => h("li", { role: "option", "aria-selected": String(i === sel), onclick: () => go(it), onmousemove: () => { sel = i; mark(); } }, it.label, h("small", null, it.hint))));
    if (!shown.length) list.replaceChildren(h("li", { class: "empty-state" }, "No matches"));
  };
  const mark = () => [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === sel)));
  input.addEventListener("input", () => {
    const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter((it) => terms.every((t) => it.hay.toLowerCase().includes(t))); sel = 0; draw();
  });
  input.addEventListener("keydown", (e) => {
    const n = Math.min(shown.length, 40);
    if (e.key === "ArrowDown") { e.preventDefault(); sel = (sel + 1) % n; mark(); list.children[sel]?.scrollIntoView({ block: "nearest" }); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = (sel - 1 + n) % n; mark(); list.children[sel]?.scrollIntoView({ block: "nearest" }); }
    else if (e.key === "Enter" && shown[sel]) { e.preventDefault(); go(shown[sel]); }
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg); draw(); dlg.showModal(); input.focus();
}
