---
name: leikhus
description: Use when working on a game project with Leikhus tools — Game Harness (26-concern coverage and evidence), Game Context (reference-first generation specs), Game Intelligence (design patterns and mechanics), or Relienne (.gamecanvas boards). Read-only by default.
---

# Leikhus

**One job each:** Relienne (`canvas` CLI) remembers decisions, pictures, and questions for the owner. **Leikhus** checks what is missing, what conflicts with locked/chosen owner decisions, and what design-pattern evidence supports a change.

## Quick Routing
- **Check readiness first:** call `leikhus_doctor` (pass `workspace` if needed). It reports `ready` or `not_ready` for `workspace`, `game_context`, `game_harness`, `gisbrain`, and `relienne`, each with the exact `nextStep`. Never assume "installed" means "configured".
- **Session-start status line:** run `bun run status:line <workspace>` (read-only, exits 0; `--hook` emits Claude Code `SessionStart` JSON) for Relienne sync lag, waiting decisions, stale open needs, and Leikhus readiness in one line.
- **If a game workspace is `not_ready`:** run `bun run setup:game <workspace> --write` (dry-run by default) to build a draft `harness-profile.json` from existing docs, create `tooling-workspace.json` when applicable, seed `gisbrain.db` from local `research/reference-dna` dossiers (`bun run seed:gis <dir>`), and sync Relienne decisions.
- **Evaluate a change, feature gap, or conflict:** `game_harness_assess` (grounds unclear-scope questions like `"snow cleaning"` in workspace docs, synced Relienne decisions, and GIS patterns; surfaces up to **5** cited gaps plus `decision_conflicts`) / `game_harness_coverage` (returns at most **5** prioritized gaps with evidence; never claims anything is "approved").
- **Look up design patterns or mechanics:** `gisbrain_query_pattern` / `gisbrain_query_mechanic`. Empty results include `result_reason` (`no_match`, `no_data`, or `not_connected`) and `next_step`.
- **Inspect workspace or preview a generation spec:** `game_context_project` / `game_context_preview` (never runs generation).
- **Board search & writes:** use Relienne's own `canvas` CLI (`canvas find`, `canvas get`, `canvas check`, `canvas sync --dry-run`) so there is only one board search. Leikhus's `relienne_*` MCP read tools stay opt-in for clients without `canvas` access.
- **Sync Relienne decisions & propose Needs You gaps:** `relienne_sync` (dry-run by default; exports `locked` and `chosen` decisions with `ownerSaid`/`quote`/`reason` to `.leikhus/relienne-decisions.json`, maps topics via `relienne_topic_map`, reports unmapped topics, and optionally proposes/posts deduplicated Needs You questions).

## Rules
1. **Stay context-efficient:** read the top 5 gaps and narrow queries rather than dumping whole boards or 26 raw areas.
2. **Read before write:** check existing evidence and board items before proposing changes. `relienne_sync` runs in dry-run mode unless `write=true` (and `post_needs=true` also requires `write=true`) with `LEIKHUS_MCP_WRITE=1`.
3. **Owner-only decisions:** even when write mode is enabled (`LEIKHUS_MCP_WRITE=1`), only create attributed notes, candidate purpose suggestions, or deduplicated Needs You questions (`--as <session>`). Never attempt to lock, choose, or confirm decisions for the owner.
4. **Allowed roots only:** workspaces and `.gamecanvas` boards must live inside configured allowed roots (`LEIKHUS_ROOTS`, defaulting to `~/Repositories`, `~/Documents/Relienne`, and `~/Documents/Game Canvas`).
5. **Single home for decisions:** treat Relienne as the owner-decision home and `.leikhus/relienne-decisions.json` as generated output—never maintain parallel manual copies.

For the full workflow, decision sync bridge, and environment presets, read [references/workflows.md](references/workflows.md).
