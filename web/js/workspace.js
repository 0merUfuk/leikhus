/** One workspace for the whole app. Saved in this browser only. */
const KEY = "leikhus.workspace";
const subs = new Set();
let value = "";
try { value = localStorage.getItem(KEY) ?? ""; } catch { /* private mode */ }
export const getWorkspace = () => value;
export function setWorkspace(v) {
  value = (v ?? "").trim();
  try { value ? localStorage.setItem(KEY, value) : localStorage.removeItem(KEY); } catch { /* ignore */ }
  subs.forEach((f) => f());
}
export const onWorkspace = (f) => (subs.add(f), () => subs.delete(f));
export const SAMPLE_PATH = "~/repos/ai-tools-dashboard/.workspaces/sample";
/** Folder params named root/ws are filled from the workspace instead of asking each time. */
export const isWorkspaceParam = (p) => p.type === "dir" && (p.name === "root" || p.name === "ws");
