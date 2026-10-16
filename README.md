# Leikhus

**Leikhus** (Old Norse *leikr*, game + *hús*, house: the house of play) is the local control room for the CLI tools in `~/repos` and Homebrew: live status, one-click actions, streamed output, run history.
No mock data: every number comes from a real command on this machine.

```bash
bun install
bun run start        # prints a one-time login link (token in the URL fragment)
bun test && bun run typecheck
```

Default URL: `http://127.0.0.1:4747` (`PORT` to change). Data: `~/.config/ai-tools-dashboard` (`AITD_HOME`): `token` (0600), `runs.jsonl`.

## Add or change a tool

Edit `registry/tools.json` (validated at startup). Each tool declares a `bin` (PATH name or path), an optional `repo`, a `version` probe, a `health` action (must be read-only, no params) and `actions`:

- `tier: "read"` runs immediately; `tier: "write"` always asks for confirmation (and the server refuses without `confirm: true`).
- `params` are typed and substituted into `args` as single argv elements: `text` (optional `pattern` regex, e.g. to keep values safe inside a JSON request), `dir` (existing directory inside `roots`) or `newdir` (fresh path inside `roots`, never overwrites, parent must be a real directory).

## Security model

- Binds `127.0.0.1` only. `Host` must be loopback (DNS-rebinding guard); state-changing requests must be same-origin.
- Token auth (32 random bytes, constant-time compare), HttpOnly + SameSite=Strict cookie, login rate-limited (5/min).
- No shell, ever: the browser can only invoke registry action ids; arguments are validated and passed as argv (`spawn`, no `sh -c`). Values starting with `-` are rejected, paths are confined to `roots`.
- Limits: 60s default timeout, 256 KB output cap, 4 concurrent runs, process-group kill on cancel/timeout.
- Strict CSP (`default-src 'none'`, own scripts/styles only); the UI never uses `innerHTML`.

## Layout

`server/` Bun server (`app.ts` routes + auth, `runner.ts` process lifecycle + history, `probe.ts` status/health, `registry.ts` validation) · `web/` zero-build ES modules · `test/` bun tests.
Art: `web/assets/aurora.webp` generated with Higgsfield (`gpt_image_2`).

## What you see

Three tools only: Game Context, Game Harness, Game Intelligence. Pick a **workspace** folder once on the Overview (or create a sample) and every action uses it. Helper actions (capabilities, sample creation) are marked `hidden` in the registry and not listed on tool pages. `bun test` runs sample workspace -> project -> preview through the real server and the installed CLIs.

## Run it

**On your machine (default, loopback only):** `bun install && bun run start`, then open the printed link.

**Hosted (one container, one customer):** the image bundles the dashboard and the three tools.

```bash
docker run -d -p 8080:8080 -v leikhus-data:/data \
  -e LEIKHUS_TOKEN=$(openssl rand -hex 32) \
  -e LEIKHUS_ALLOWED_HOSTS=leikhus.your-domain.com \
  ghcr.io/0merufuk/leikhus:latest
```

Hosted mode refuses to start without a token of at least 32 characters, only answers for hosts you list, and sets `Secure` cookies behind HTTPS. Data (workspaces, history, knowledge base) lives in `/data`; give it a persistent volume. CI builds and pushes the image to GitHub Container Registry on every push to `master` (private package).

Settings: `PORT`, `LEIKHUS_HOST`, `LEIKHUS_TOKEN`, `LEIKHUS_ALLOWED_HOSTS`, `LEIKHUS_ROOTS`, `LEIKHUS_WORKSPACES`, `LEIKHUS_FORCE_SECURE=1` (always set Secure cookies, for HTTPS proxies that do not send `X-Forwarded-Proto`).

**Free, no plan: Docker + Cloudflare quick tunnel** (runs while your computer is on; the URL changes when the tunnel restarts):

```bash
docker network create lk
docker run -d --name leikhus --network lk -v leikhus-data:/data -e LEIKHUS_TOKEN=<64 hex> -e LEIKHUS_FORCE_SECURE=1 -e LEIKHUS_ALLOWED_HOSTS=<tunnel host> leikhus:local
docker run -d --name leikhus-tunnel --network lk cloudflare/cloudflared tunnel --no-autoupdate --url http://leikhus:8080
```

**Why not Vercel:** the tools are command line programs that need a persistent disk (file locks, SQLite, reference images). Vercel functions are short-lived and read-only, so this runs on a container host (Railway, Fly.io, any Docker host) instead.
