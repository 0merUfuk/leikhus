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

## Not deployed on purpose

Higgsfield websites ship as public Cloudflare Workers, which cannot reach local CLIs and would expose command execution. This runs locally by design.

## Product site

Public showcase (no command execution, waitlist only): https://toolhall.higgsfield.app. Source: `~/repos/toolhall-site`.
