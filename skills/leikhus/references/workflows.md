# Leikhus Workflows & Configuration

## The 4-Tool Loop (One Job Each)
- **Relienne (`canvas` CLI)** remembers owner decisions, visual references, and Needs You questions. Prefer `canvas` directly for board searches/reads/writes so there is only one board search.
- **Leikhus** checks what is missing, what conflicts with locked/chosen decisions, and what research patterns apply:
  1. **Game Harness (`game-harness`)** — maps a task onto the 26 game-dev concerns, caps coverage at 5 prioritized gaps with evidence, grounds unclear-scope queries in workspace docs + synced decisions + GIS, and flags potential `decision_conflicts`.
  2. **Game Intelligence (`gisbrain`)** — queries the local knowledge base for patterns, principles, and mechanic-emotion mappings (`bun run seed:gis <dir>` seeds local `research/reference-dna` dossiers without an LLM key). Empty results report `result_reason` (`no_match`, `no_data`, or `not_connected`) plus `next_step`.
  3. **Game Context (`game-context`)** — inspects workspace projects (`tooling-workspace.json`) and previews reference-first generation specs. Never invokes generation.
  4. **Relienne bridge (`relienne_sync`)** — syncs approved decisions into `.leikhus/relienne-decisions.json` (generated read-only copy) and proposes/posts deduplicated Needs You items. The `relienne_*` MCP read actions remain opt-in (`--tools canvas`).

## One-Line Session Status & Setup
```bash
bun run status:line <workspace>           # one line: Relienne sync/waiting/stale needs + Leikhus readiness
bun run status:line <workspace> --hook    # Claude Code SessionStart JSON hook output
bun run setup:game <workspace>            # dry-run draft profile, tooling-workspace, GIS seed, decision sync
bun run setup:game <workspace> --write    # apply safe drafts (add --link-gis to link sealed GIS snapshot)
bun run seed:gis <research/reference-dna> # deterministic dossier import (no LLM)
```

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
| `LEIKHUS_MCP_TOOLS` | `default` | `default` (`core` + `relienne_sync`), `core`, `canvas` (opt-in `relienne_*`), `all`, or comma list of tool ids |
| `LEIKHUS_MCP_WRITE` | unset | Set `1` to expose guarded write actions |
| `LEIKHUS_MCP_INCLUDE_HIDDEN` | unset | Set `1` to expose internal health-probe actions |
| `LEIKHUS_MCP_MAX_CHARS` | `64000` | Truncation ceiling for tool outputs (minified JSON) |
| `LEIKHUS_MCP_CACHE_MS` | `15000` | TTL cache for identical read calls (cleared on write) |
| `LEIKHUS_MCP_CONCURRENCY` | `4` | Max concurrent CLI subprocesses |
| `LEIKHUS_RUNTIME_DIR` | `~/.local/share/leikhus/runtime` | Reusable runtime dir for plugin installs |
| `LEIKHUS_ROOTS` | `~/Repositories,~/Documents/Relienne,~/Documents/Game Canvas` | Allowed folders |

## Troubleshooting
Run `leikhus_doctor` to see installed binaries, versions, active tool filter, allowed roots, and exact fix hints.
