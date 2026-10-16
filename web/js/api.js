export class AuthError extends Error {}
async function req(path, init = {}) {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) }, credentials: "same-origin" });
  if (res.status === 401 && path !== "/api/login") throw new AuthError("Unauthorized");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? res.statusText), { status: res.status });
  return data;
}
const post = (p, body) => req(p, { method: "POST", body: JSON.stringify(body ?? {}) });
export const api = {
  login: (token) => post("/api/login", { token }),
  logout: () => post("/api/logout"),
  session: () => req("/api/session"),
  tools: (refresh) => req("/api/tools" + (refresh ? "?refresh=1" : "")),
  system: () => req("/api/system"),
  runs: () => req("/api/runs"),
  config: () => req("/api/config"),
  workspace: (path) => req("/api/workspace?path=" + encodeURIComponent(path)),
  run: (id) => req("/api/runs/" + id),
  start: (tool, action, params, confirm) => post("/api/run", { tool, action, params, confirm }),
  cancel: (id) => post(`/api/runs/${id}/cancel`),
  stream: (id) => new EventSource(`/api/runs/${id}/stream`),
};
