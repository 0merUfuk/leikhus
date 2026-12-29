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

## Install as a Plugin (Claude Code & Codex)

Leikhus ships native plugin and marketplace manifests (`.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/marketplace.json`, `.mcp.json`, and progressive-disclosure `skills/leikhus/`). On first launch, `scripts/mcp-launch.sh` automatically bootstraps the Python tool wheels into `~/.local/share/leikhus/runtime` (reused across plugin upgrades).

- **Claude Code:**
  ```
  /plugin install leikhus --marketplace 0merUfuk/leikhus
  ```
  Then enable/disable **Leikhus** per project or globally in `/plugin`.
- **Codex:** add `0merUfuk/leikhus` via the plugin manager (`codex plugin`) to load the shared skill and `.mcp.json`.
- **One-command setup & session status:**
  ```bash
  bun run setup:game ~/Repositories/my-game            # dry-run draft harness-profile.json, tooling-workspace.json, GIS seed, Relienne sync
  bun run setup:game ~/Repositories/my-game --write    # apply safe drafts (never marks anything approved)
  bun run seed:gis <path/to/research/reference-dna>    # seed local pattern library from Markdown dossiers (no LLM key)
  bun run status:line ~/Repositories/my-game           # one line: Relienne sync/waiting/stale needs + Leikhus readiness (--hook for SessionStart)
  ```
- **One job each:** use Relienne's `canvas` CLI directly for searching/reading/recording owner decisions, pictures, and Needs You questions. Use **Leikhus** to check what is missing (capped at 5 prioritized gaps with evidence), flag potential `decision_conflicts` against `.leikhus/relienne-decisions.json`, and query `gisbrain` design patterns (empty results say `no_match`, `no_data`, or `not_connected` with `next_step`).
- **Diagnostics:** call `leikhus_doctor` inside any session to see `ready` / `not_ready` / `optional_missing` status for each part (`workspace`, `game_context`, `game_harness`, `gisbrain`, `relienne`) with exact next steps.

Relienne (`canvas`) is optional: if it isn't installed on a user's machine, `relienne_*` tools are skipped cleanly with zero errors. If you already use `canvas` directly, prefer `--tools core` so you don't duplicate board search.

## Use it from Claude and Codex (manual MCP toggle)

Leikhus also runs as a **project-scoped** MCP connector, so it never loads tools into unrelated repos or bloats your context window. Switch it on or off for a specific folder with `leikhus-mcp` (symlinked to `~/.local/bin/leikhus-mcp`, or `bun run mcp:on` / `mcp:off`):

```bash
leikhus-mcp on ~/Repositories/my-game                    # read-only, this project only
leikhus-mcp on ~/Repositories/my-game --tools canvas     # Relienne tools only
leikhus-mcp on ~/Repositories/my-game --tools core       # Game Context + Harness + Intelligence
leikhus-mcp on ~/Repositories/my-game --write            # opt in to guarded write tools
leikhus-mcp status ~/Repositories/my-game                # shows both project and global status
leikhus-mcp off ~/Repositories/my-game                   # disable for this project
```

In Claude Code this uses `--scope local` (no git noise, no bleed into other repos). In Codex it writes `<project>/.codex/config.toml`. Add `--global` only if you explicitly want it enabled across every repo. For other clients, `bun run mcp:config [project-folder] [tools]` prints ready-to-paste lines.

### Context & performance guards

- **Hidden probes skipped:** internal health actions (`capabilities`, `schema`) are omitted unless `LEIKHUS_MCP_INCLUDE_HIDDEN=1`.
- **Tool filtering:** `LEIKHUS_MCP_TOOLS` defaults to `core` + `relienne_sync` (so standalone `canvas` stays the single board search). Pass `all` or `canvas` to opt into `relienne_*` board read/write actions, `core` for strictly non-Relienne tools, or a comma list of tool ids—skipped tools aren't even probed on disk.
- **Compact responses:** JSON output is minified and capped at `LEIKHUS_MCP_MAX_CHARS` (default `64000`).
- **Low overhead:** read calls use a short TTL cache (`LEIKHUS_MCP_CACHE_MS`, default `15000`, cleared on any write) and subprocesses are capped at `LEIKHUS_MCP_CONCURRENCY` (default `4`).
- **Safety:** read-only by default, allowed roots enforced (`LEIKHUS_ROOTS`), no shell execution. `LEIKHUS_MCP_WRITE=1` exposes sample workspace, knowledge base setup, and Relienne `--as <session>` notes/suggestions/needs—never lock/choose/owner-confirm actions. `Relienne.app` itself stays free of bundled MCP or telemetry.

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

`relienne_sync` (MCP) and `scripts/sync-relienne.ts` (CLI) run a dry-run-by-default, idempotent bridge between [Relienne](https://github.com/0merUfuk/relienne) and Game Harness:

- **Decision sync:** reads `.gamecanvas` boards directly via `canvas find` (or flat `.json` boards), exports `locked` and `chosen` decisions that carry `ownerSaid`, `quote`, or `reason` (skipping `candidate` decisions) to `.leikhus/relienne-decisions.json`, links mapped topics via `relienne_topic_map` as structured evidence in `harness-profile.json`, and lists unmapped topics (such as `"Other"`) explicitly in the sync summary.
- **Reverse loop (`Needs You`):** when `--propose-needs` / `propose_needs=true` is passed, proposes Needs You questions for Game Harness dimensions missing human judgment (or explicit `--needs-json` / `needs`), deduplicated against existing board Needs. Posting (`--post-needs` / `post_needs=true`) requires `--write` (`write=true` and `LEIKHUS_MCP_WRITE=1` in MCP) and attributes items via `--as <session>`.

```bash
# Dry-run (default): preview synced decisions, unmapped topics, and deduped Needs proposals
bun scripts/sync-relienne.ts <board.gamecanvas|board.json> <repo-dir> [harness-profile.json] --propose-needs

# Write updates and post non-duplicate Needs You questions
bun scripts/sync-relienne.ts <board.gamecanvas|board.json> <repo-dir> --write --propose-needs --post-needs --as leikhus-sync
```

## Layout

`server/` Bun server (routes + auth, process runner, status probes, registry) · `web/` zero-build ES modules · `registry/` tool definitions · `docker/wheels/` the three tool packages · `scripts/setup.sh` · `brand/` icon · `test/`.
