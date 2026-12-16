import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { syncRelienneToLeikhus } from "../scripts/sync-relienne";

describe("Relienne -> Leikhus bridge", () => {
  test("exports only locked decisions with a reason and maps topics to dimensions", () => {
    const tmp = mkdtempSync(join(tmpdir(), "leikhus-relienne-"));
    try {
      const boardPath = join(tmp, "board.json");
      const repoDir = join(tmp, "game-repo");
      mkdtempSync; // unused, use mkdirSync via writeFileSync
      const { mkdirSync } = require("fs");
      mkdirSync(repoDir, { recursive: true });

      writeFileSync(
        boardPath,
        JSON.stringify({
          decisions: [
            { id: "d1", title: "Noir lighting", topic: "Lighting", status: "locked", reason: "High contrast silhouette" },
            { id: "d2", title: "Draft HUD", topic: "UI", status: "candidate", reason: "Testing" },
            { id: "d3", title: "Locked no reason", topic: "Audio", status: "locked", reason: "" },
            { id: "d4", title: "Rope feel", topic: "Controls", status: "locked", reason: "Responsive swing" },
          ],
        })
      );

      writeFileSync(
        join(repoDir, "harness-profile.json"),
        JSON.stringify({
          game: "test-game",
          traits: [],
          relienne_topic_map: {
            Lighting: "art_visual_identity",
            UI: "ui_ux_onboarding",
          },
          dimensions: {},
        })
      );

      const res = syncRelienneToLeikhus(boardPath, repoDir);

      expect(res.exportedCount).toBe(2);
      expect(res.mappedDimensions).toEqual(["art_visual_identity"]);
      expect(res.unmappedTopics).toEqual(["Controls"]);

      const snapshot = JSON.parse(readFileSync(res.snapshotPath, "utf8"));
      expect(snapshot.locked_decisions.map((d: any) => d.id)).toEqual(["d1", "d4"]);

      const updatedProfile = JSON.parse(readFileSync(join(repoDir, "harness-profile.json"), "utf8"));
      expect(updatedProfile.dimensions.art_visual_identity.evidence).toEqual([
        ".leikhus/relienne-decisions.json",
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
