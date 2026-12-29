#!/usr/bin/env python3
"""Deterministically seed a gisbrain SQLite DB (and optional sealed snapshot) from local research dossiers.

Uses gisbrain.ingest.parse_research_path with zero LLM calls and zero invented claims:
every game, pattern, principle, and mechanic-emotion link cites exact file:line evidence
from the supplied Markdown dossiers and stays lifecycle_state='candidate' under
model='deterministic-dossier-v1' so downstream consumers never mistake it for human-curated
or LLM-reviewed authority.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from typing import Any

from gisbrain.db import DB_SCHEMA_VERSION, Database, SCHEMA_VERSION
from gisbrain.ingest import EvidenceFragment, parse_research_path
from gisbrain.models import utc_now
from gisbrain.readonly import SealedKnowledge, validate_snapshot

MODEL_NAME = "deterministic-dossier-v1"
PROMPT_VERSION = "dossier-parse-v1"

HEADING_PREFIX_RE = re.compile(r"^#{1,6}\s+")
NUMBER_PREFIX_RE = re.compile(r"^(?:Principle\s+)?\d+(?:\.\d+)*[\s.:—–-]+", re.IGNORECASE)
WHY_RE = re.compile(r"\*\*Why it works:\*\*\s*(.+?)(?=\n\s*\*\*|\n\s*###|\Z)", re.IGNORECASE | re.DOTALL)
RELEVANCE_RE = re.compile(
    r"\*\*Relevance(?: to [^*]+)?:\*\*\s*(?:\*\*(HIGH|MEDIUM|LOW)\*\*)?[.:,\s—–-]*(.+?)(?=\n\s*\*\*|\Z)",
    re.IGNORECASE | re.DOTALL,
)
CONF_INLINE_RE = re.compile(r"\*\*Confidence:\s*([^*]+)\*\*", re.IGNORECASE)
MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")

# Emotion cues used only when explicitly present in a dossier fragment alongside a mechanic.
EMOTION_DEFS: dict[str, tuple[str, str, str, tuple[str, ...]]] = {
    "satisfaction": (
        "Satisfaction",
        "reward",
        "Sense of progress and tactile payoff from visible state change.",
        ("satisf", "reward", "gratify", "payoff", "cathar", "transform"),
    ),
    "flow": (
        "Flow",
        "engagement",
        "Uninterrupted rhythm where effort matches feedback and sightlines.",
        ("flow", "rhythm", "momentum", "zen", "meditative", "relax", "calm"),
    ),
    "clarity": (
        "Clarity",
        "cognitive",
        "Legible cause, effect, and target state without perceptual ambiguity.",
        ("legib", "readab", "clarity", "clear", "ambigu", "recover"),
    ),
    "wonder": (
        "Wonder",
        "exploration",
        "Curiosity and atmospheric discovery driven by vantage and weather.",
        ("wonder", "curios", "discover", "atmosphere", "postcard", "vista"),
    ),
    "mastery": (
        "Mastery",
        "competence",
        "Confidence from skill growth, precision, and measurable completion.",
        ("mastery", "skill", "precision", "accomplish", "complete"),
    ),
    "social_joy": (
        "Social joy",
        "social",
        "Shared laughter, coordination, and mutual recovery with a partner.",
        ("co-op", "partner", "team", "laughter", "funny", "social", "shared"),
    ),
    "tension": (
        "Tension",
        "challenge",
        "Urgency and risk created by hazards, weather, or coordination stakes.",
        ("tension", "urgency", "hazard", "risk", "pressure", "frustrat", "panic"),
    ),
}

MECHANIC_DEFS: dict[str, tuple[str, str, tuple[str, ...]]] = {
    "cleaning": ("Cleaning / surface restoration", "core-verb", ("clean", "wash", "scrub", "dirt", "grime", "squeegee", "residue", "erod")),
    "dirt_detection": ("Dirt detection / highlight", "accessibility", ("highlight", "detect", "remaining", "missed", "outline", "locator")),
    "weather_environment": ("Weather and environment", "environment", ("snow", "ice", "winter", "frost", "weather", "rain", "wind", "fog", "haze", "lighting", "atmosphere", "biome", "environment")),
    "surface_contrast": ("Surface material contrast", "visual-feedback", ("contrast", "roughness", "specular", "reflective", "albedo", "color", "material", "glass")),
    "level_segmentation": ("Level segmentation and sightlines", "level-design", ("sightline", "segment", "geometry", "crevice", "vertical", "height", "altitude", "map", "route")),
    "coop_coordination": ("Co-op coordination", "multiplayer", ("co-op", "cooperative", "partner", "two-player", "multiplayer", "team", "handoff")),
    "physics_handling": ("Physics handling and feel", "feel", ("physics", "ragdoll", "momentum", "weight", "cable", "force", "clumsy", "control")),
    "progression_rewards": ("Continuous and discrete rewards", "progression", ("progress", "checkpoint", "recap", "reward", "unlock", "upgrade", "tier", "job")),
    "exploration_vantage": ("Exploration and vantage", "exploration", ("explore", "climb", "glide", "summit", "vista", "view", "landmark")),
}


def clean_md(text: str, limit: int = 500) -> str:
    text = HEADING_PREFIX_RE.sub("", text.strip())
    text = MARKDOWN_LINK_RE.sub(r"\1", text)
    text = re.sub(r"[`*_]+", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        cut = text.rfind(" ", 0, limit - 3)
        text = (text[:cut] if cut > limit // 2 else text[: limit - 3]).rstrip(" ,.;:") + "..."
    return text


def infer_confidence(raw: str | None, text: str) -> tuple[float, str]:
    blob = f"{raw or ''} {text}"
    m = CONF_INLINE_RE.search(blob)
    token = (raw or (m.group(1) if m else "")).lower()
    if "high" in token:
        return 0.78, "high"
    if "low" in token:
        return 0.42, "low"
    return 0.62, "medium"


def stable_id(prefix: str, *parts: str) -> str:
    h = hashlib.sha256("\0".join(parts).encode("utf-8")).hexdigest()[:12]
    return f"{prefix}-{h}"


def strip_body(content: str) -> str:
    lines = content.splitlines()
    if lines and lines[0].lstrip().startswith("#"):
        lines = lines[1:]
    return "\n".join(lines).strip()


def extract_principle_parts(fragment: EvidenceFragment) -> tuple[str, str, list[str]]:
    heading = clean_md(NUMBER_PREFIX_RE.sub("", fragment.heading), 160)
    body = strip_body(fragment.content)
    why_m = WHY_RE.search(body)
    rel_m = RELEVANCE_RE.search(body)
    why = clean_md(why_m.group(1), 400) if why_m else clean_md(body, 400)
    if not why:
        why = f"Observed in dossier section: {heading}"
    transfers: list[str] = []
    if rel_m:
        rel_note = clean_md(rel_m.group(2), 180)
        if rel_note:
            transfers.append(rel_note)
    if fragment.game_id:
        transfers.append(fragment.game_id)
    return heading, why, transfers


def detect_keys(text: str, defs: dict[str, Any], keyword_index: int) -> list[str]:
    low = text.lower()
    hits: list[str] = []
    for key, spec in defs.items():
        if any(k in low for k in spec[keyword_index]):
            hits.append(key)
    return hits


def build_plan(research_path: Path) -> dict[str, Any]:
    corpus = parse_research_path(research_path)
    doc_hashes = sorted(f"{Path(d.source_path).name}:{d.sha256}" for d in corpus.documents)
    corpus_fingerprint = hashlib.sha256("\n".join(doc_hashes).encode("utf-8")).hexdigest()
    corpus_id = f"local-dossier-{hashlib.sha256(str(research_path.resolve()).encode('utf-8')).hexdigest()[:8]}"
    gen_id = f"gen-{corpus_fingerprint[:12]}-{PROMPT_VERSION}"
    return {
        "corpus": corpus,
        "corpus_id": corpus_id,
        "corpus_fingerprint": corpus_fingerprint,
        "gen_id": gen_id,
    }


def write_sealed_snapshot(source_db: Path, snapshot_out: Path, generation_ids: list[str]) -> str:
    snapshot_out.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = snapshot_out.with_suffix(snapshot_out.suffix + ".tmp")
    for suffix in ("", "-wal", "-shm", "-journal"):
        p = Path(str(tmp_path) + suffix)
        if p.exists():
            p.unlink()
    with closing(sqlite3.connect(str(source_db))) as src, closing(sqlite3.connect(str(tmp_path))) as dst:
        src.backup(dst)
        dst.execute("PRAGMA journal_mode=DELETE")
        dst.commit()
    for suffix in ("-wal", "-shm", "-journal"):
        p = Path(str(tmp_path) + suffix)
        if p.exists():
            p.unlink()
    with closing(SealedKnowledge(tmp_path).connect()) as check_conn:
        validate_snapshot(check_conn, generation_ids)
    os.replace(tmp_path, snapshot_out)
    digest = hashlib.sha256(snapshot_out.read_bytes()).hexdigest()
    return digest


def table_counts(db: Database) -> dict[str, int]:
    tables = (
        "games",
        "evidence_sources",
        "mechanics",
        "emotions",
        "design_principles",
        "patterns",
        "mechanic_emotion_mappings",
    )
    with closing(db.connect()) as conn:
        return {t: int(conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]) for t in tables}


def seed_database(
    research_path: Path,
    db_path: Path,
    *,
    dry_run: bool = False,
    snapshot_out: Path | None = None,
) -> dict[str, Any]:
    plan = build_plan(research_path)
    corpus = plan["corpus"]
    corpus_id: str = plan["corpus_id"]
    corpus_fingerprint: str = plan["corpus_fingerprint"]
    gen_id: str = plan["gen_id"]

    db = Database(db_path)
    already_seeded = False
    if db_path.exists() and db.is_initialized():
        with closing(db.connect()) as conn:
            row = conn.execute(
                "SELECT id, status FROM knowledge_generations WHERE corpus_id = ? AND corpus_fingerprint = ? AND prompt_version = ? AND model = ?",
                (corpus_id, corpus_fingerprint, PROMPT_VERSION, MODEL_NAME),
            ).fetchone()
            if row and row["status"] == "active":
                already_seeded = True
                gen_id = row["id"]

    if already_seeded:
        counts = table_counts(db)
        result: dict[str, Any] = {
            "status": "already_seeded",
            "dry_run": dry_run,
            "db_path": str(db_path),
            "generation_id": gen_id,
            "corpus_id": corpus_id,
            "corpus_fingerprint": corpus_fingerprint,
            "documents": len(corpus.documents),
            "games": len(corpus.games),
            "fragments": len(corpus.fragments),
            "counts": counts,
            "model": MODEL_NAME,
        }
        if snapshot_out is not None and not dry_run:
            active_ids = db.active_generation_ids()
            sha = write_sealed_snapshot(db_path, snapshot_out, active_ids)
            result["snapshot_path"] = str(snapshot_out)
            result["snapshot_sha256"] = sha
            result["generation_ids"] = active_ids
        return result

    now = utc_now().strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    game_by_id = {g.game.id: g.game for g in corpus.games}

    evidence_rows: list[tuple[Any, ...]] = []
    game_evidence_rows: set[tuple[str, str]] = set()
    mechanic_rows: dict[str, tuple[Any, ...]] = {}
    emotion_rows: dict[str, tuple[Any, ...]] = {}
    game_mechanic_rows: set[tuple[str, str]] = set()
    principle_rows: list[tuple[Any, ...]] = []
    principle_evidence_rows: set[tuple[str, str]] = set()
    principle_game_rows: set[tuple[str, str]] = set()
    pattern_rows: list[tuple[Any, ...]] = []
    pattern_evidence_rows: set[tuple[str, str]] = set()
    pattern_game_rows: set[tuple[str, str]] = set()
    mapping_rows: list[tuple[Any, ...]] = []
    mapping_evidence_rows: set[tuple[str, str]] = set()
    mapping_game_rows: set[tuple[str, str]] = set()
    seen_mappings: set[tuple[str, str, str]] = set()

    for frag in corpus.fragments:
        ev = frag.as_evidence_source()
        gid = frag.game_id if frag.game_id in game_by_id else None
        evidence_rows.append(
            (ev.id, ev.source_type.value, ev.reference, gid, ev.excerpt, ev.confidence_weight, now)
        )
        if gid:
            game_evidence_rows.add((gid, ev.id))

        combined_text = f"{frag.heading}\n{frag.content}"
        conf_val, conf_label = infer_confidence(frag.confidence_raw, frag.content)
        game_title = game_by_id[gid].title if gid else "Cross-game synthesis"
        genre_ctx = game_by_id[gid].genre if gid else "cooperative / simulation"

        mech_keys = detect_keys(combined_text, MECHANIC_DEFS, 2)
        emo_keys = detect_keys(combined_text, EMOTION_DEFS, 3)

        for mk in mech_keys:
            mid = f"mech-{mk}"
            if mid not in mechanic_rows:
                name, cat, _ = MECHANIC_DEFS[mk]
                mechanic_rows[mid] = (mid, name, cat, f"Extracted from reference dossiers ({name}).", now)
            if gid:
                game_mechanic_rows.add((gid, mid))

        if frag.section_kind == "reusable-dna":
            title, why, transfers = extract_principle_parts(frag)
            if title and why:
                pid = stable_id("prin", corpus_fingerprint, frag.id)
                principle_rows.append(
                    (pid, title, why, conf_val, conf_label, json.dumps(transfers), now, "candidate", None, None)
                )
                principle_evidence_rows.add((pid, ev.id))
                if gid:
                    principle_game_rows.add((pid, gid))

                pat_id = stable_id("pat", corpus_fingerprint, frag.id)
                desc = f"{title}: {why}"
                ctx = f"{game_title} · reusable-dna · {Path(frag.source_path).name}:{frag.start_line}-{frag.end_line}"
                pattern_rows.append(
                    (pat_id, "success", clean_md(desc, 520), ctx, conf_val, conf_label, pid, now, "candidate", None, None)
                )
                pattern_evidence_rows.add((pat_id, ev.id))
                if gid:
                    pattern_game_rows.add((pat_id, gid))

        elif frag.section_kind == "synthesis":
            body = clean_md(strip_body(frag.content), 520)
            if len(body) >= 40:
                pat_id = stable_id("pat", corpus_fingerprint, frag.id)
                ctx = f"Cross-game synthesis · {clean_md(frag.heading, 100)} · {Path(frag.source_path).name}:{frag.start_line}-{frag.end_line}"
                pattern_rows.append(
                    (pat_id, "success", body, ctx, conf_val, conf_label, None, now, "candidate", None, None)
                )
                pattern_evidence_rows.add((pat_id, ev.id))

        elif frag.section_kind == "avoid-copying":
            items = [ln.lstrip("-* ").strip() for ln in frag.content.splitlines() if ln.strip().startswith(("-", "*"))]
            if not items:
                items = [strip_body(frag.content)]
            for idx, item in enumerate(items):
                cleaned = clean_md(item, 420)
                if len(cleaned) < 20:
                    continue
                pat_id = stable_id("pat-fail", corpus_fingerprint, frag.id, str(idx))
                ctx = f"{game_title} · avoid-copying · {Path(frag.source_path).name}:{frag.start_line}-{frag.end_line}"
                pattern_rows.append(
                    (pat_id, "failure", cleaned, ctx, conf_val, conf_label, None, now, "candidate", None, None)
                )
                pattern_evidence_rows.add((pat_id, ev.id))
                if gid:
                    pattern_game_rows.add((pat_id, gid))

        elif frag.section_kind in ("observed", "analysis"):
            # Capture environment/weather/snow/cleaning observations as queryable patterns
            # so queries like "snow", "weather", "environment", and "clean" cite real evidence.
            low = combined_text.lower()
            if any(k in low for k in ("snow", "ice", "winter", "weather", "atmosphere", "lighting", "dirt", "grime", "clean", "wash")):
                body = clean_md(strip_body(frag.content), 460)
                if len(body) >= 40:
                    pat_id = stable_id("pat-obs", corpus_fingerprint, frag.id)
                    ctx = f"{game_title} · {frag.section_kind} · {clean_md(frag.heading, 80)} · {Path(frag.source_path).name}:{frag.start_line}-{frag.end_line}"
                    pattern_rows.append(
                        (pat_id, "success", body, ctx, min(conf_val, 0.65), conf_label if conf_val <= 0.65 else "medium", None, now, "candidate", None, None)
                    )
                    pattern_evidence_rows.add((pat_id, ev.id))
                    if gid:
                        pattern_game_rows.add((pat_id, gid))

        # Mechanic -> emotion mappings only where the same fragment explicitly mentions both.
        if frag.section_kind in ("reusable-dna", "analysis", "synthesis") and mech_keys and emo_keys:
            cause = clean_md(strip_body(frag.content), 360)
            if len(cause) >= 30:
                for mk in mech_keys[:2]:
                    mid = f"mech-{mk}"
                    for ek in emo_keys[:1]:
                        eid = f"emo-{ek}"
                        map_key = (mid, eid, gid or "synthesis")
                        if map_key in seen_mappings:
                            continue
                        seen_mappings.add(map_key)
                        if eid not in emotion_rows:
                            en, ec, ed, _ = EMOTION_DEFS[ek]
                            emotion_rows[eid] = (eid, en, ec, ed, ec, now)
                        map_id = stable_id("map", corpus_fingerprint, frag.id, mk, ek)
                        mapping_rows.append(
                            (map_id, mid, eid, cause, min(conf_val, 0.65), "medium", genre_ctx, now, "candidate", None, None)
                        )
                        mapping_evidence_rows.add((map_id, ev.id))
                        if gid:
                            mapping_game_rows.add((map_id, gid))

    planned_counts = {
        "games": len(corpus.games),
        "evidence_sources": len(evidence_rows),
        "mechanics": len(mechanic_rows),
        "emotions": len(emotion_rows),
        "design_principles": len(principle_rows),
        "patterns": len(pattern_rows),
        "mechanic_emotion_mappings": len(mapping_rows),
    }

    if dry_run:
        return {
            "status": "dry_run",
            "dry_run": True,
            "db_path": str(db_path),
            "generation_id": gen_id,
            "corpus_id": corpus_id,
            "corpus_fingerprint": corpus_fingerprint,
            "documents": len(corpus.documents),
            "games": len(corpus.games),
            "fragments": len(corpus.fragments),
            "planned_counts": planned_counts,
            "model": MODEL_NAME,
        }

    db_path.parent.mkdir(parents=True, exist_ok=True)
    if not db.is_initialized():
        db.initialize()

    extraction_id = stable_id("ext", corpus_fingerprint, MODEL_NAME)
    chunk_id = "chunk-dossier-all"

    with closing(db.connect()) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            # Mark any prior active generation from the same corpus_id as superseded so
            # sealed snapshot binding stays unambiguous.
            prev_active = conn.execute(
                "SELECT id FROM knowledge_generations WHERE status = 'active' AND corpus_id = ?",
                (corpus_id,),
            ).fetchall()
            for r in prev_active:
                conn.execute(
                    "UPDATE knowledge_generations SET status = 'superseded', superseded_at = ? WHERE id = ?",
                    (now, r["id"]),
                )

            conn.execute(
                """INSERT INTO knowledge_generations
                   (id, corpus_id, corpus_fingerprint, prompt_version, model, expected_chunks, status, created_at)
                   VALUES (?, ?, ?, ?, ?, 1, 'building', ?)""",
                (gen_id, corpus_id, corpus_fingerprint, PROMPT_VERSION, MODEL_NAME, now),
            )
            conn.execute(
                """INSERT INTO extraction_history
                   (id, source_path, source_sha256, status, started_at, completed_at,
                    sections_processed, entities_created_json, model, prompt_version,
                    generation_id, chunk_id, created_at)
                   VALUES (?, ?, ?, 'running', ?, NULL, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    extraction_id,
                    str(research_path.resolve()),
                    corpus_fingerprint,
                    now,
                    len(corpus.fragments),
                    json.dumps(planned_counts),
                    MODEL_NAME,
                    PROMPT_VERSION,
                    gen_id,
                    chunk_id,
                    now,
                ),
            )

            for rg in corpus.games:
                g = rg.game
                conn.execute(
                    """INSERT OR IGNORE INTO games
                       (id, title, genre, subgenre, developer, release_year, platform_json,
                        engine, steam_app_id, description, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        g.id, g.title, g.genre, g.subgenre, g.developer, g.release_year,
                        json.dumps(g.platform), g.engine, g.steam_app_id, g.description, now, now,
                    ),
                )

            conn.executemany(
                """INSERT OR IGNORE INTO evidence_sources
                   (id, source_type, reference, game_id, excerpt, confidence_weight, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                evidence_rows,
            )
            conn.executemany(
                "INSERT OR IGNORE INTO game_evidence (game_id, evidence_id) VALUES (?, ?)",
                sorted(game_evidence_rows),
            )

            members: list[tuple[str, str, str, str, str]] = []
            for row in mechanic_rows.values():
                conn.execute(
                    "INSERT OR IGNORE INTO mechanics (id, name, category, description, created_at) VALUES (?, ?, ?, ?, ?)",
                    row,
                )
                members.append((gen_id, extraction_id, "mechanics", row[0], now))
            conn.executemany(
                "INSERT OR IGNORE INTO game_mechanics (game_id, mechanic_id) VALUES (?, ?)",
                sorted(game_mechanic_rows),
            )

            for row in emotion_rows.values():
                conn.execute(
                    "INSERT OR IGNORE INTO emotions (id, name, category, description, psychological_need, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    row,
                )
                members.append((gen_id, extraction_id, "emotions", row[0], now))

            for row in principle_rows:
                conn.execute(
                    """INSERT INTO design_principles
                       (id, principle, why_it_works, confidence, confidence_label, transfers_to_json,
                        created_at, lifecycle_state, deprecated_reason, superseded_by)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    row,
                )
                members.append((gen_id, extraction_id, "design_principles", row[0], now))
            conn.executemany(
                "INSERT OR IGNORE INTO principle_evidence (principle_id, evidence_id) VALUES (?, ?)",
                sorted(principle_evidence_rows),
            )
            conn.executemany(
                "INSERT OR IGNORE INTO principle_games (principle_id, game_id) VALUES (?, ?)",
                sorted(principle_game_rows),
            )

            for row in pattern_rows:
                conn.execute(
                    """INSERT INTO patterns
                       (id, pattern_type, description, context, confidence, confidence_label,
                        design_principle_id, created_at, lifecycle_state, deprecated_reason, superseded_by)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    row,
                )
                members.append((gen_id, extraction_id, "patterns", row[0], now))
            conn.executemany(
                "INSERT OR IGNORE INTO pattern_evidence (pattern_id, evidence_id) VALUES (?, ?)",
                sorted(pattern_evidence_rows),
            )
            conn.executemany(
                "INSERT OR IGNORE INTO pattern_games (pattern_id, game_id) VALUES (?, ?)",
                sorted(pattern_game_rows),
            )

            for row in mapping_rows:
                conn.execute(
                    """INSERT INTO mechanic_emotion_mappings
                       (id, mechanic_id, emotion_id, causal_mechanism, confidence, confidence_label,
                        genre_context, created_at, lifecycle_state, deprecated_reason, superseded_by)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    row,
                )
                members.append((gen_id, extraction_id, "mechanic_emotion_mappings", row[0], now))
            conn.executemany(
                "INSERT OR IGNORE INTO pattern_evidence (mapping_id, evidence_id) VALUES (?, ?)",
                sorted(mapping_evidence_rows),
            )
            conn.executemany(
                "INSERT OR IGNORE INTO mapping_games (mapping_id, game_id) VALUES (?, ?)",
                sorted(mapping_game_rows),
            )

            conn.executemany(
                """INSERT OR IGNORE INTO knowledge_generation_members
                   (generation_id, extraction_id, entity_type, entity_id, created_at)
                   VALUES (?, ?, ?, ?, ?)""",
                members,
            )

            conn.execute(
                "UPDATE extraction_history SET status = 'completed', completed_at = ? WHERE id = ?",
                (now, extraction_id),
            )
            conn.execute(
                "UPDATE knowledge_generations SET status = 'active', completed_at = ?, activated_at = ? WHERE id = ?",
                (now, now, gen_id),
            )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

    result = {
        "status": "seeded",
        "dry_run": False,
        "db_path": str(db_path),
        "generation_id": gen_id,
        "corpus_id": corpus_id,
        "corpus_fingerprint": corpus_fingerprint,
        "documents": len(corpus.documents),
        "games": len(corpus.games),
        "fragments": len(corpus.fragments),
        "created_counts": planned_counts,
        "counts": table_counts(db),
        "model": MODEL_NAME,
    }
    if snapshot_out is not None:
        active_ids = db.active_generation_ids()
        sha = write_sealed_snapshot(db_path, snapshot_out, active_ids)
        result["snapshot_path"] = str(snapshot_out)
        result["snapshot_sha256"] = sha
        result["generation_ids"] = active_ids
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed gisbrain DB from local Markdown research dossiers (no LLM).")
    parser.add_argument("research_path", help="Directory or Markdown dossier file compatible with gisbrain.ingest.")
    parser.add_argument("--db", default=os.environ.get("GIS_DB_PATH") or str(Path.home() / ".config/leikhus/gis/gisbrain.db"))
    parser.add_argument("--snapshot-out", default=None, help="Optional path to write a sealed read-only SQLite snapshot.")
    parser.add_argument("--dry-run", action="store_true", help="Parse and print planned counts without writing.")
    args = parser.parse_args()

    rp = Path(args.research_path).expanduser().resolve()
    if not rp.exists():
        print(json.dumps({"status": "error", "error": f"research path not found: {rp}"}))
        return 1
    db_path = Path(args.db).expanduser().resolve()
    snap = Path(args.snapshot_out).expanduser().resolve() if args.snapshot_out else None

    try:
        res = seed_database(rp, db_path, dry_run=args.dry_run, snapshot_out=snap)
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}))
        return 1
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
