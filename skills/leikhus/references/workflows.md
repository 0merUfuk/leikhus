# Leikhus Workflows & Configuration

## The 4-Tool Loop
1. **Game Harness (`game-harness`)** — maps a task onto the 26 game-dev concerns and reports missing evidence and human-only judgments (`profile-template`, `check-profile`, `coverage`, `assess`, `dimensions`, `inspect-registry`, `validate-evidence`).
2. **Game Intelligence (`gisbrain`)** — queries the local knowledge base for patterns and mechanics (`stats`, `query-pattern`, `query-mechanic`). Requires a one-time `init` write when creating a fresh DB.
3. **Game Context (`game-context`)** — inspects workspace projects and previews reference-first generation specs (`project`, `preview`, `history`). Never invokes generation.
4. **Relienne (`canvas`)** — reads `.gamecanvas` boards (`check`, `find`, `get`, `purposes`). Optional: if `canvas` is not installed, `relienne_*` tools are hidden cleanly.

## Syncing Locked Decisions to Harness Evidence
Only locked decisions with a reason are exported from a Relienne board into a game repo:

```bash
bun scripts/sync-relienne.ts <board.json> <repo-dir> [harness-profile.json]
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
