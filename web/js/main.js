import { h, toast } from "./ui.js";
import { api, AuthError } from "./api.js";
import { load, startPolling, store, subscribe } from "./store.js";
import { overview } from "./views/overview.js";
import { toolView } from "./views/tool.js";
import { runsView } from "./views/runs.js";
import { openPalette } from "./palette.js";

const app = document.getElementById("app");
let cleanup = null;

function loginScreen(message = "") {
  const input = h("input", { type: "password", name: "token", placeholder: "Access token", autocomplete: "current-password", required: true, "aria-label": "Access token", class: "tokeninput" });
  const err = h("div", { class: "err", role: "alert" }, message);
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try { await api.login(input.value); boot(); } catch (ex) { err.textContent = ex.message; }
  } },
    h("img", { src: "/assets/mark.svg", width: 36, height: 36, alt: "" }),
    h("h1", null, "Tools Control"),
    h("p", null, "Local access token. It is printed in the terminal when the server starts and stored in ~/.config/ai-tools-dashboard/token."),
    input, err, h("button", { class: "btn primary", type: "submit" }, "Unlock"));
  
  app.replaceChildren(h("main", { class: "login" }, form));
  input.focus();
}

function shell() {
  const nav = h("nav", { class: "nav", "aria-label": "Primary" });
  const count = h("span", { class: "count" });
  const foot = h("div", { class: "side-foot" });
  const main = h("section", { id: "main", tabindex: "-1" });
  const search = h("button", { class: "search", onclick: openPalette, "aria-label": "Search tools and actions" }, "Search tools & actions", h("kbd", null, "⌘K"));
  const refresh = h("button", { class: "btn", onclick: async (e) => {
    e.currentTarget.disabled = true;
    try { await load(true); toast("Status refreshed"); } catch (ex) { toast(ex.message, true); }
    e.currentTarget.disabled = false;
  } }, "Refresh");
  const lock = h("button", { class: "btn ghost", onclick: async () => { await api.logout(); loginScreen(); } }, "Lock");
  app.replaceChildren(h("div", { class: "shell" },
    h("aside", { class: "side" },
      h("div", { class: "brand" }, h("img", { src: "/assets/mark.svg", alt: "" }), "Tools Control"),
      nav, foot),
    h("div", { class: "main" }, h("div", { class: "top" }, search, refresh, lock), main)));
  const renderNav = () => {
    const cur = location.hash || "#/";
    const link = (href, text, n) => h("a", { href, "aria-current": cur === href ? "page" : null }, text, n != null ? h("span", { class: "count" }, String(n)) : null);
    nav.replaceChildren(link("#/", "Overview"), link("#/runs", "Run history"),
      h("div", { class: "label" }, "Tools"),
      ...store.tools.map((t) => link("#/tool/" + t.id, t.name)));
    const s = store.system;
    foot.replaceChildren(...(s ? [h("div", null, `${s.host} · ${s.cores} cores`), h("div", null, `load ${s.load.map((x) => x.toFixed(2)).join(" ")}`)] : []));
  };
  subscribe(renderNav); renderNav();
  return { main, renderNav };
}

function route(main, renderNav) {
  cleanup?.(); cleanup = null;
  renderNav();
  const [, view, id, act] = (location.hash || "#/").split("/");
  main.replaceChildren(); delete main.dataset.rendered;
  cleanup = view === "tool" ? toolView(main, decodeURIComponent(id ?? ""), act && decodeURIComponent(act)) : view === "runs" ? runsView(main) : overview(main);
}

async function boot() {
  try {
    await api.session();
    await load();
  } catch (e) { return e instanceof AuthError ? loginScreen() : loginScreen(e.message); }
  startPolling();
  const { main, renderNav } = shell();
  window.addEventListener("hashchange", () => route(main, renderNav));
  document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); } });
  route(main, renderNav);
}

// A token in the URL fragment (never sent to the server) logs in once and is stripped.
const m = location.hash.match(/token=([0-9a-f]+)/);
if (m) {
  history.replaceState(null, "", location.pathname);
  api.login(m[1]).then(boot, () => loginScreen("That link's token is invalid."));
} else boot();
