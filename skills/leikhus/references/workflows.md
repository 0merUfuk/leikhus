# Leikhus Workflows & Configuration

## The 4-Tool Loop
1. **Game Harness (`game-harness`)** — maps a task onto the 26 game-dev concerns and reports missing evidence and human-only judgments (`profile-template`, `check-profile`, `coverage`, `assess`, `dimensions`, `inspect-registry`, `validate-evidence`).
2. **Game Intelligence (`gisbrain`)** — queries the local knowledge base for patterns and mechanics (`stats`, `query-pattern`, `query-mechanic`). Requires a one-time `init` write when creating a fresh DB.
3. **Game Context (`game-context`)** — inspects workspace projects and previews reference-first generation specs (`project`, `preview`, `history`). Never invokes generation.
4. **Relienne (`canvas`)** — reads `.gamecanvas` boards (`check`, `find`, `get`, `purposes`). Optional: if `canvas` is not installed, `relienne_*` tools are hidden cleanly.

## Syncing Owner Decisions & Reverse-Loop Needs (`relienne_sync`)
Ownership stays strictly separated:
- **Relienne (`.gamecanvas`)** owns human taste, visual references, Needs You inbox, and owner decisions (`locked`, `chosen`).
- **Leikhus (`game-harness`, `game-context`, `gisbrain`)** owns the 26-dimension completeness map, evidence evaluation, and generation context specs.
- **Game repo code** owns implementation.

`relienne_sync` (MCP) and `scripts/sync-relienne.ts` (CLI) bridge Relienne and Game Harness with dry-run by default and idempotent updates:
- **Board sources:** reads `.gamecanvas` boards directly via `canvas find` as well as flat `.json` boards.
- **Decision filtering:** exports non-archived `locked` and `chosen` decisions that carry owner rationale (`ownerSaid`, `quote`, or `reason`), while excluding `candidate` decisions.
- **Topic mapping & unmapped reporting:** maps decision topics to Game Harness's 26 dimension IDs via `relienne_topic_map` in `harness-profile.json`, links `.leikhus/relienne-decisions.json` as structured file evidence (`{ kind: "file", path: ".leikhus/relienne-decisions.json", source: "automated" }`), and explicitly lists unmapped topics (such as `"Other"`) with counts in the sync summary.
- **Reverse loop (`Harness gap → Relienne Needs You`):** with `propose_needs=true` (`--propose-needs`), inspects `game-harness coverage` (or explicit `needs` / `--needs-json`) for dimensions missing human judgment and deduplicates against existing board Needs (exact title, `[dimension:...]` tag, and token/substring similarity). With `post_needs=true` + `write=true` (requires `LEIKHUS_MCP_WRITE=1` in MCP, or `--write --post-needs` in CLI), posts non-duplicate Needs attributed via `--as <session>` (`leikhus-sync` by default).

```bash
# Dry-run decision sync + Needs You gap proposals
bun scripts/sync-relienne.ts <board.gamecanvas|board.json> <repo-dir> [harness-profile.json] --propose-needs

# Apply .leikhus/relienne-decisions.json + harness-profile.json updates and post deduplicated Needs
bun scripts/sync-relienne.ts <board.gamecanvas|board.json> <repo-dir> --write --propose-needs --post-needs --as leikhus-sync
```

## Context & Runtime Controls
| Env var | Default | Purpose |
| :--- | :--- | :--- |
| `LEIKHUS_MCP_TOOLS` | `all` | Preset (`all`, `core`, `canvas`) or comma list of tool ids |
| `LEIKHUS_MCP_WRITE` | unset | Set `1` to expose guarded write actions |
| `LEIKHUS_MCP_INCLUDE_HIDDEN` | unset | Set `1` to expose internal health-probe actions |
| `LEIKHUS_MCP_MAX_CHARS` | `64000` | Truncation ceiling for tool outputs (minified JSON) |
| `LEIKHUS_MCP_CACHE_MS` | `15000` | TTL cache for identical read calls (cleared on write) |
| `LEIKHUS_MCP_CONCURRENCY` | `4` | Max concurrent CLI subprocesses |
| `LEIKHUS_RUNTIME_DIR` | `~/.local/share/leikhus/runtime` | Reusable runtime dir for plugin installs |
| `LEIKHUS_ROOTS` | `~/Repositories,~/Documents/Relienne,~/Documents/Game Canvas` | Allowed folders |

## Troubleshooting
Run `leikhus_doctor` to see installed binaries, versions, active tool filter, allowed roots, and exact fix hints.
