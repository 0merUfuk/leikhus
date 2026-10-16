import { h, dot, toast, confirmDialog, dur, statusState } from "../ui.js";
import { api } from "../api.js";
import { load, toolById, subscribe } from "../store.js";

export function toolView(main, id, focusAction) {
  const tool = toolById(id);
  if (!tool) { main.replaceChildren(h("a", { class: "crumb", href: "#/" }, "← Overview"), h("div", { class: "empty-state" }, "Unknown tool.")); return; }

  let es = null, current = null;
  const out = h("pre", { tabindex: "0", "aria-label": "Command output" }, h("span", { class: "empty" }, "Run an action to see live output here."));
  const cmd = h("code", null, "No run yet");
  const state = h("span", { class: "chip" }, "idle");
  const cancel = h("button", { class: "btn sm", hidden: true, onclick: () => current && api.cancel(current).catch((e) => toast(e.message, true)) }, "Cancel");
  const copy = h("button", { class: "btn sm ghost", onclick: () => navigator.clipboard?.writeText(out.textContent).then(() => toast("Output copied")) }, "Copy");
  const term = h("div", { class: "panel term" },
    h("div", { class: "term-bar" }, dot(), cmd, state, cancel, copy), out);

  async function attach(runId) {
    es?.close(); current = runId; out.textContent = ""; cancel.hidden = false;
    state.textContent = "running"; state.className = "chip";
    const { run } = await api.run(runId);
    cmd.textContent = run.command; cmd.title = run.command;
    term.querySelector(".dot").className = "dot run";
    es = api.stream(runId);
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data);
      if (ev.t === "out") { const stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 24; out.append(ev.d); if (stick) out.scrollTop = out.scrollHeight; }
      else {
        es.close(); cancel.hidden = true;
        const r = ev.run;
        state.textContent = `${r.status}${r.exitCode != null ? ` · exit ${r.exitCode}` : ""} · ${dur(r.startedAt, r.endedAt)}`;
        term.querySelector(".dot").className = "dot " + statusState(r.status);
        if (!out.textContent.trim()) out.append("(no output)");
        if (r.tier === "write") load(true).catch(() => {});
      }
    };
    es.onerror = () => { es.close(); };
  }

  async function run(a, inputs, btn) {
    const params = Object.fromEntries(inputs.map(([n, el]) => [n, el.value]));
    let confirm = false;
    if (a.tier === "write") {
      confirm = await confirmDialog(`${tool.name}: ${a.label}`, a.cmd.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? ""));
      if (!confirm) return;
    }
    btn.disabled = true;
    try { const { id: rid } = await api.start(tool.id, a.id, params, confirm); await attach(rid); }
    catch (e) { toast(e.message, true); }
    btn.disabled = false;
  }

  function actionRow(a) {
    const inputs = a.params.map((p) => [p.name, h("input", { type: "text", placeholder: p.placeholder ?? "", required: p.required, "aria-label": p.label, autocomplete: "off", spellcheck: false })]);
    const btn = h("button", { class: "btn" + (a.tier === "write" ? " warn" : ""), type: "submit", disabled: !tool.status.installed }, "Run");
    const form = h("form", { class: "action", id: "act-" + a.id, onsubmit: (e) => { e.preventDefault(); run(a, inputs, btn); } },
      h("div", { class: "action-row" },
        h("div", null, h("div", { class: "title" }, a.label), a.desc ? h("div", { class: "desc" }, a.desc) : null),
        h("span", { class: "spacer" }), a.health ? h("span", { class: "chip" }, "health") : null,
        h("span", { class: "chip" + (a.tier === "write" ? " write" : "") }, a.tier), btn),
      inputs.length ? h("div", { class: "params" }, ...a.params.map((p, i) => h("label", { class: "field" }, p.label, inputs[i][1]))) : null);
    return { form, btn, inputs };
  }

  const rows = tool.actions.map(actionRow);
  const header = h("div");
  const details = h("dl", { class: "kv" });
  const render = () => {
    const t = toolById(id), s = t.status;
    header.replaceChildren(
      h("a", { class: "crumb", href: "#/" }, "← Overview"),
      h("h1", null, t.name),
      h("p", { class: "lede" }, t.summary));
    const kv = [["Status", s.health.line],
      s.version && ["Version", s.version], s.repoPath && ["Path", s.repoPath.replace(/^\/Users\/[^/]+/, "~")],
      s.git && ["Branch", `${s.git.branch}${s.git.dirty ? ` (${s.git.dirty} changed)` : " (clean)"}`],
      s.git && ["Last commit", `${s.git.last} · ${s.git.ago}`], s.health.ms ? ["Health check", `${s.health.ms} ms`] : null].filter(Boolean);
    details.replaceChildren(...kv.flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)]));
  };
  render();
  main.replaceChildren(header,
    h("div", { class: "tool-grid" },
      h("div", { class: "panel" }, details, ...(rows.length ? rows.map((r) => r.form) : [h("div", { class: "empty-state" }, "No runnable actions. This tool is driven from its own workflow.")])),
      term));

  if (focusAction) {
    const i = tool.actions.findIndex((a) => a.id === focusAction);
    if (i >= 0) {
      const { form, btn } = rows[i];
      form.scrollIntoView({ block: "center" }); form.classList.add("flash"); setTimeout(() => form.classList.remove("flash"), 1200);
      const first = form.querySelector("input");
      if (first) first.focus(); else if (tool.actions[i].tier === "read") btn.click();
    }
  }
  const off = subscribe(render);
  return () => { off(); es?.close(); };
}
