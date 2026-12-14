import { describe, expect, it } from "vitest";
import { formatChanges } from "../src/notes-store";

describe("recent_changes formatting", () => {
  it("prints one line per change, newest first, in Brasília time", () => {
    // 2026-12-09T17:03:00Z is 14:03 in São Paulo (UTC-3)
    const when = Date.UTC(2026, 11, 9, 17, 3) / 1000;
    expect(formatChanges([{ when, subject: "write: revisoes/csirt.md" }, { when: when - 86400, subject: "move: a.md -> b.md" }])).toBe(
      "2026-12-09 14:03 · write: revisoes/csirt.md\n2026-12-08 14:03 · move: a.md -> b.md",
    );
  });

  it("returns an empty string when there are no changes", () => {
    expect(formatChanges([])).toBe("");
  });
});
