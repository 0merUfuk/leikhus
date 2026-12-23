# Leikhus

**Leikhus** (Old Norse *leikr*, game + *hús*, house: the house of play) is one local control room for four game tools: **Game Context**, **Game Harness**, **Game Intelligence** and **Relienne** (`canvas`). Pick a workspace once, then run, watch and replay everything from a simple dashboard. Everything runs on your own machine.

## Quick start

You need [Bun](https://bun.sh) (`brew install oven-sh/bun/bun`) and Python 3.11 or newer (`brew install python@3.13`). Qualified on macOS with Apple silicon.

```bash
git clone https://github.com/0merUfuk/leikhus.git
cd leikhus
bun run setup     # installs the three tools into ./.tools and the dashboard dependencies
bun run start     # prints a one-time login link, open it
```

The link is the only login. Open it once and the browser stays signed in. On the first screen choose **Create a sample** to try everything on a sample game workspace, or point it at your own folder.

Update later: `git pull && bun run setup`.

## What you see

Four tools: **Game Context**, **Game Harness**, **Game Intelligence**, and **Relienne** (`canvas`). Game Harness knows the whole of game development: 26 concerns (design, art, audio, networking, legal, release, ...), keeps a per-game profile of what evidence you have for each, and tells you what is missing and what only a person can judge (`Coverage`, `Assess a task`, `Starter profile`). It never says anything is approved. Relienne connects `.gamecanvas` boards so you can check board health, search decisions/visuals/needs, inspect provenance, and read the Purpose tree—while keeping agent notes, suggested approaches, and Needs You questions behind confirmation and `--as <session>`. A **workspace** folder is chosen once on the Overview and every action uses it. Results are shown as a readable tree (switch to raw any time). Anything that changes files asks for confirmation first. Run history is kept locally.

Game Intelligence needs a one-time **Set up knowledge base** (creates a local database). Its analysis and prediction commands use your own model key; the dashboard only exposes read-only queries.

## Use it from Claude and Codex (MCP)

Leikhus also runs as an MCP server, so agents can use all four tools directly: inspect a project, preview a generation spec, validate evidence, query knowledge, and read/check Relienne `.gamecanvas` boards. Switch it on and off with one command: `leikhus-mcp on [workspace-folder]`, `leikhus-mcp off`, `leikhus-mcp status` (after `ln -s "$PWD/scripts/leikhus-mcp" ~/.local/bin/leikhus-mcp`, or `bun run mcp:on` / `mcp:off`). It registers or removes the server in Claude Code and enables or disables it in Codex; new sessions pick the change up. It is off by default. For other clients, `bun run mcp:config [workspace-folder]` prints the setup lines.

Agents get read-only tools by default. Folders must stay inside the allowed roots (`LEIKHUS_ROOTS`), and arguments are validated, never passed through a shell. Set `LEIKHUS_MCP_WRITE=1` to also expose the actions that change files (sample workspace, knowledge base setup, and Relienne `--as <session>` notes, candidate purpose suggestions, and Needs You questions). Relienne MCP integration lives strictly in Leikhus—`Relienne.app` itself stays free of any bundled MCP server or telemetry, and no lock/choose/owner-confirm action is exposed.

## Safety

- Listens on `127.0.0.1` only. Token login, HttpOnly cookie, same-origin checks, rate-limited login.
- No shell: the browser can only start actions defined in `registry/tools.json`; arguments are validated and passed as separate arguments.
- Folders must be inside your allowed roots (default `~/Repositories`, `~/Documents/Relienne`, `~/Documents/Game Canvas`, plus Leikhus's own sample folder). Change with `LEIKHUS_ROOTS=/path/a,/path/b bun run start`.
- 60 second timeout and 256 KB output cap per run.

Data lives in `~/.config/leikhus` (token, history, knowledge base). Delete the folder to reset.

## Add or change an action

Edit `registry/tools.json` (validated at startup). Each action declares its arguments and a tier: `read` runs immediately, `write` always asks. Parameter types: `text` (optional `pattern`; `json: true` for free text that goes inside a JSON request: it is escaped, so it can never add fields), `dir`, `newdir`. Helper actions can be marked `hidden`.

## Tests

`bun test` (includes a real run of sample workspace, project and preview through the installed tools) and `bun run typecheck`.

## Docker (optional, builds locally from this repo)

```bash
docker build -t leikhus .
docker run -d -p 8080:8080 -v leikhus-data:/data -e LEIKHUS_TOKEN=$(openssl rand -hex 32) -e LEIKHUS_ALLOWED_HOSTS=localhost leikhus
```

Network mode refuses to start without a token of at least 32 characters and only answers for hosts you list (`LEIKHUS_ALLOWED_HOSTS`). Other settings: `PORT`, `LEIKHUS_HOST`, `LEIKHUS_ROOTS`, `LEIKHUS_WORKSPACES`, `LEIKHUS_FORCE_SECURE=1`. Inside a container the tools only see `/data`.

## Relienne bridge

Sync locked decisions (with a reason) from a [Relienne](https://github.com/0merUfuk/relienne) board into a game repo's `.leikhus/relienne-decisions.json` and link them as evidence in `harness-profile.json` using `relienne_topic_map`:

```bash
bun scripts/sync-relienne.ts <board.json> <repo-dir> [harness-profile.json]
```

## Layout

`server/` Bun server (routes + auth, process runner, status probes, registry) · `web/` zero-build ES modules · `registry/` tool definitions · `docker/wheels/` the three tool packages · `scripts/setup.sh` · `brand/` icon · `test/`.
