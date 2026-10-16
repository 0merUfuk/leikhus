import { h, dot, toast, confirmDialog, dur, statusState, jsonTree } from "../ui.js";
import { api } from "../api.js";
import { load, toolById, subscribe } from "../store.js";
import { getWorkspace, isWorkspaceParam } from "../workspace.js";

// Game Harness coverage/assess results read best as a short table; everything else stays a tree.
const STATE_TONE = { evidence_present: "ok", review_claimed_current: "ok", partial_evidence: "warn", review_claimed_stale: "warn", no_evidence: "bad", unprofiled: "bad", declared_not_applicable: "mute", not_in_scope: "mute" };
const VERDICT_TEXT = { unclear_scope: "No concern matched: here is the open checklist", needs_evidence: "Evidence is missing", needs_human_judgment: "Evidence is there, a person still has to judge", ready_for_owner: "Ready for the owner to decide" };
function dimensionView(result) {
  const d = result?.data;
  const rows = d && (d.dimensions ?? d.touched);
  if (!Array.isArray(rows) || !rows.length || !rows[0].state) return null;
  const detail = (r) => r.gaps?.[0] ?? (r.why ? `${r.why.join(", ")} · ${r.confidence}` : r.claimed_reason ?? "");
  const head = d.verdict ? h("div", { class: "dim-verdict" }, h("strong", null, d.verdict.replaceAll("_", " ")), h("span", null, VERDICT_TEXT[d.verdict] ?? "")) : h("div", { class: "dim-verdict" }, ...Object.entries(d.counts ?? {}).map(([k, n]) => h("span", { class: "dim-count " + (STATE_TONE[k] ?? "") }, `${n} ${k.replaceAll("_", " ")}`)));
  const body = rows.map((r) => h("div", { class: "dim-row" }, h("span", { class: "dim-name" }, r.name ?? r.id.replaceAll("_", " ")),
    h("span", { class: "dim-state " + (STATE_TONE[r.state] ?? "") }, r.state.replaceAll("_", " ")), h("span", { class: "dim-detail" }, detail(r))));
  const extra = d.checklist?.length ? h("div", { class: "dim-detail" }, "Open: " + d.checklist.join(", ").replaceAll("_", " ")) : null;
  return h("div", { class: "dim-table" }, head, ...body, extra);
}

export function toolView(main, id, focusAction) {
  const tool = toolById(id);
  if (!tool) { main.replaceChildren(h("a", { class: "crumb", href: "#/" }, "← Overview"), h("div", { class: "empty-state" }, "Unknown tool.")); return; }

  let es = null, current = null;
  const out = h("pre", { tabindex: "0", "aria-label": "Command output" }, h("span", { class: "empty" }, "Run something to see the result here."));
  const cmd = h("code", null, "No run yet");
  const state = h("span", { class: "chip" }, "idle");
  const cancel = h("button", { class: "btn sm", hidden: true, onclick: () => current && api.cancel(current).catch((e) => toast(e.message, true)) }, "Cancel");
  const copy = h("button", { class: "btn sm ghost", onclick: () => navigator.clipboard?.writeText(out.textContent).then(() => toast("Copied")) }, "Copy");
  const tree = h("div", { class: "term-tree", hidden: true });
  const view = h("button", { class: "btn sm ghost", hidden: true, onclick: () => { const raw = !out.hidden; out.hidden = raw; tree.hidden = !raw; view.textContent = raw ? "Raw" : "Readable"; } }, "Raw");
  const term = h("div", { class: "panel term" }, h("div", { class: "term-bar" }, dot(), cmd, state, cancel, view, copy), out, tree);

  async function attach(runId) {
    es?.close(); current = runId; out.textContent = ""; out.hidden = false; tree.hidden = true; tree.replaceChildren(); view.hidden = true; cancel.hidden = false;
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
        try { const data = JSON.parse(out.textContent); if (data && typeof data === "object") { tree.replaceChildren(dimensionView(data) ?? jsonTree(data)); out.hidden = true; tree.hidden = false; view.hidden = false; view.textContent = "Raw"; } } catch { /* plain text */ }
        if (r.tier === "write") load(true).catch(() => {});
      }
    };
    es.onerror = () => { es.close(); };
  }

  async function run(a, inputs, btn) {
    const params = Object.fromEntries(inputs.map(([n, el]) => [n, el.value]));
    for (const p of a.params) if (isWorkspaceParam(p)) params[p.name] = getWorkspace();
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
    const needsWs = a.params.some(isWorkspaceParam);
    const own = a.params.filter((p) => !isWorkspaceParam(p));
    const inputs = own.map((p) => [p.name, h("input", { type: "text", value: p.default ?? "", placeholder: p.placeholder ?? "", required: p.required, "aria-label": p.label, autocomplete: "off", spellcheck: false })]);
    const noWs = needsWs && !getWorkspace();
    const btn = h("button", { class: "btn" + (a.tier === "write" ? " warn" : ""), type: "submit", disabled: !tool.status.installed || noWs }, "Run");
    const form = h("form", { class: "action", id: "act-" + a.id, onsubmit: (e) => { e.preventDefault(); run(a, inputs, btn); } },
      h("div", { class: "action-row" },
        h("div", null, h("div", { class: "title" }, a.label), a.desc ? h("div", { class: "desc" }, a.desc) : null),
        h("span", { class: "spacer" }), a.tier === "write" ? h("span", { class: "chip write" }, "changes files") : null, btn),
      noWs ? h("div", { class: "desc" }, h("a", { href: "#/" }, "Choose a workspace"), " first.") : null,
      inputs.length ? h("div", { class: "params" }, ...own.map((p, i) => h("label", { class: "field" }, p.label, inputs[i][1]))) : null);
    return { form, btn };
  }

  const shown = tool.actions.filter((a) => !a.hidden);
  const rows = shown.map(actionRow);
  const header = h("div");
  const render = () => {
    const t = toolById(id), s = t.status;
    header.replaceChildren(
      h("a", { class: "crumb", href: "#/" }, "← Overview"),
      h("h1", null, t.name),
      h("p", { class: "lede" }, t.summary),
      h("p", { class: "tool-status" }, dot(/not initialized/i.test(s.health.line) ? "" : s.health.state === "ok" ? "ok" : s.health.state === "fail" ? "fail" : ""), /not initialized/i.test(s.health.line) ? "Not set up yet. Use \"Set up knowledge base\" below." : s.health.line));
  };
  render();
  main.replaceChildren(header,
    h("div", { class: "tool-grid" }, h("div", { class: "panel" }, ...rows.map((r) => r.form)), term));

  if (focusAction) {
    const i = shown.findIndex((a) => a.id === focusAction);
    if (i >= 0) {
      const { form, btn } = rows[i];
      form.scrollIntoView({ block: "center" }); form.classList.add("flash"); setTimeout(() => form.classList.remove("flash"), 1200);
      const first = form.querySelector("input");
      if (first) first.focus(); else if (shown[i].tier === "read" && !btn.disabled) btn.click();
    }
  }
  const off = subscribe(render);
  return () => { off(); es?.close(); };
}
