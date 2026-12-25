---
name: leikhus
description: Use when working on a game project with Leikhus tools — Game Harness (26-concern coverage and evidence), Game Context (reference-first generation specs), Game Intelligence (design patterns and mechanics), or Relienne (.gamecanvas boards). Read-only by default.
---

# Leikhus

Use Leikhus to pair engineering/design rigor with visual decision tracking.

## Quick Routing
- **Check setup / missing tools:** call `leikhus_doctor` first.
- **Evaluate a change or gap:** `game_harness_assess` / `game_harness_coverage` (never claims anything is "approved").
- **Look up design patterns or mechanics:** `gisbrain_query_pattern` / `gisbrain_query_mechanic`.
- **Inspect workspace or preview a generation spec:** `game_context_project` / `game_context_preview` (never runs generation).
- **Inspect a Relienne `.gamecanvas` board:** `relienne_check`, `relienne_find`, `relienne_get`, `relienne_purposes`.
- **Sync Relienne decisions & propose Needs You gaps:** `relienne_sync` (dry-run by default; exports `locked` and `chosen` decisions with `ownerSaid`/`quote`/`reason` to `.leikhus/relienne-decisions.json`, maps topics via `relienne_topic_map`, reports unmapped topics, and optionally proposes/posts deduplicated Needs You questions).

## Rules
1. **Stay context-efficient:** pass narrow `text`/`limit` filters rather than dumping whole boards.
2. **Read before write:** check existing evidence and board items before proposing changes. `relienne_sync` runs in dry-run mode unless `write=true` (and `post_needs=true` also requires `write=true`) with `LEIKHUS_MCP_WRITE=1`.
3. **Owner-only decisions:** even when write mode is enabled (`LEIKHUS_MCP_WRITE=1`), only create attributed notes, candidate purpose suggestions, or deduplicated Needs You questions (`--as <session>`). Never attempt to lock, choose, or confirm decisions for the owner.
4. **Allowed roots only:** workspaces and `.gamecanvas` boards must live inside configured allowed roots (`LEIKHUS_ROOTS`, defaulting to `~/Repositories`, `~/Documents/Relienne`, and `~/Documents/Game Canvas`).

For the full 4-tool loop, decision sync bridge, and environment presets, read [references/workflows.md](references/workflows.md).
