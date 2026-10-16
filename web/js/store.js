import { api } from "./api.js";
/** Single shared snapshot of tools + system. Views subscribe; polling pauses when the tab is hidden. */
export const store = { tools: [], groups: {}, system: null, loaded: false, subs: new Set() };
const emit = () => store.subs.forEach((f) => f());

export async function load(refresh = false) {
  const [t, s] = await Promise.all([api.tools(refresh), api.system()]);
  store.tools = t.tools; store.groups = t.groups; store.system = s; store.loaded = true; emit();
}
export const subscribe = (f) => (store.subs.add(f), () => store.subs.delete(f));
export const toolById = (id) => store.tools.find((t) => t.id === id);

let timer;
export function startPolling() {
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) load(true).catch(() => {}); }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) api.system().then((s) => { store.system = s; emit(); }).catch(() => {}); });
}
