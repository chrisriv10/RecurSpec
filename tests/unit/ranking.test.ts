import { describe, expect, it } from "vitest";
import { buildDecision, rankCandidates, selectCandidate } from "../../src/recovery/ranking.js";
import type { ExtractedAdvice } from "../../src/types/result.js";

function advice(overrides: Partial<ExtractedAdvice> & { command: string }): ExtractedAdvice {
  return {
    args: [],
    raw: overrides.command,
    source: "stderr",
    line: 1,
    confidence: 0.8,
    pattern: "test",
    ...overrides
  };
}

describe("rankCandidates", () => {
  it("prefers higher confidence first", () => {
    const ranked = rankCandidates([
      advice({ command: "b", confidence: 0.7 }),
      advice({ command: "a", confidence: 0.95 })
    ]);
    expect(ranked[0]?.command).toBe("a");
  });

  it("prefers stderr by default", () => {
    const ranked = rankCandidates([
      advice({ command: "a", source: "stdout", confidence: 0.8 }),
      advice({ command: "b", source: "stderr", confidence: 0.8 })
    ]);
    expect(ranked[0]?.command).toBe("b");
  });

  it("honours a stdout preference", () => {
    const ranked = rankCandidates(
      [
        advice({ command: "a", source: "stdout", confidence: 0.8 }),
        advice({ command: "b", source: "stderr", confidence: 0.8 })
      ],
      { prefer: ["stdout", "stderr"] }
    );
    expect(ranked[0]?.command).toBe("a");
  });

  it("prefers commands related to the original CLI", () => {
    const ranked = rankCandidates(
      [
        advice({ command: "npm", confidence: 0.9 }),
        advice({ command: "acme", confidence: 0.9 })
      ],
      { originalCommand: "acme" }
    );
    expect(ranked[0]?.command).toBe("acme");
  });

  it("ranks non-help fix commands above help commands on equal confidence", () => {
    const ranked = rankCandidates([
      advice({ command: "go", args: ["help", "vet"], confidence: 0.9, line: 2 }),
      advice({ command: "go", args: ["tool", "vet", "help"], confidence: 0.9, line: 3 }),
      advice({ command: "go", args: ["mod", "tidy"], confidence: 0.9, line: 4 })
    ]);
    expect(ranked[0]?.args).toEqual(["mod", "tidy"]);
    expect(selectCandidate([advice({ command: "go", args: ["help", "mod", "init"], confidence: 0.9 })]).kind).toBe("single");
  });
});

describe("selectCandidate", () => {
  it("returns none when empty", () => {
    expect(selectCandidate([])).toEqual({ kind: "none" });
  });

  it("returns single for one candidate", () => {
    const c = advice({ command: "acme" });
    expect(selectCandidate([c])).toEqual({ kind: "single", candidate: c });
  });

  it("flags low-confidence ambiguity instead of guessing", () => {
    const out = selectCandidate([advice({ command: "a", confidence: 0.7 }), advice({ command: "b", confidence: 0.7 })]);
    expect(out.kind).toBe("ambiguous");
  });

  it("picks a clear high-confidence winner", () => {
    const top = advice({ command: "a", confidence: 0.95 });
    const out = selectCandidate([top, advice({ command: "b", confidence: 0.7 })]);
    expect(out).toEqual({ kind: "single", candidate: top });
  });

  it("populates ambiguity_reason for every ambiguous path", () => {
    const low = selectCandidate([
      advice({ command: "a", confidence: 0.7 }),
      advice({ command: "b", confidence: 0.65 })
    ]);
    expect(low.kind).toBe("ambiguous");
    if (low.kind === "ambiguous") {
      expect(low.ambiguityReason).toBe(
        "top candidate confidence 0.70 is below threshold 0.80 across 2 candidate(s)"
      );
    }

    const tied = selectCandidate([
      advice({ command: "a", confidence: 0.85, source: "stderr", line: 2 }),
      advice({ command: "b", confidence: 0.85, source: "stderr", line: 3 })
    ]);
    expect(tied.kind).toBe("ambiguous");
    if (tied.kind === "ambiguous") {
      expect(tied.ambiguityReason).toBe(
        "equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker"
      );
    }

    const altGroup = { id: "g1", relation: "alternative" as const, evidence: "inline 'or' connector", index: 0, size: 2 };
    const alt = selectCandidate([
      advice({ command: "a", confidence: 0.9, group: altGroup }),
      advice({ command: "b", confidence: 0.8, group: { ...altGroup, index: 1 } })
    ]);
    expect(alt.kind).toBe("ambiguous");
    if (alt.kind === "ambiguous") {
      expect(alt.evidence).toBe("inline 'or' connector");
      expect(alt.ambiguityReason).toBe("mutually exclusive alternatives (2 options): inline 'or' connector");
    }

    const brokenSeqGroup = { id: "s1", relation: "sequence" as const, evidence: "bare Run label", index: 0, size: 2 };
    const brokenSeq = selectCandidate([
      advice({ command: "a", confidence: 0.9, group: brokenSeqGroup })
    ]);
    expect(brokenSeq.kind).toBe("ambiguous");
    if (brokenSeq.kind === "ambiguous") {
      expect(brokenSeq.evidence).toBe("recovery sequence could not be reconstructed completely");
      expect(brokenSeq.ambiguityReason).toBe(
        "recovery sequence could not be reconstructed completely (1 of 2 steps extracted)"
      );
    }
  });
});

describe("buildDecision rationale fields", () => {
  it("adds deterministic rank_reason while keeping reason intact", () => {
    const first = advice({
      command: "acme",
      args: ["init"],
      source: "stderr",
      line: 7,
      confidence: 0.9,
      pattern: "hint-colon"
    });
    const second = advice({
      command: "other",
      args: ["fix"],
      source: "stdout",
      line: 12,
      confidence: 0.7,
      pattern: "fenced-code-block"
    });
    const selection = selectCandidate([first, second], { prefer: ["stderr", "stdout"] });
    const decision = buildDecision("single", selection, [first, second], {
      prefer: ["stderr", "stdout"],
      originalCommand: "acme"
    });
    expect(decision.candidates[0]?.rank_reason).toBe(
      "hint-colon, stderr line 7; confidence 0.90; stderr preferred; matches original CLI"
    );
    expect(decision.candidates[0]?.reason).toBe(
      "confidence 0.90; stderr preferred; matches original CLI. selected as the highest-ranked executable advice"
    );
    expect(decision.candidates[1]?.rank_reason).toBe(
      "fenced-code-block, stdout line 12; confidence 0.70"
    );
    expect("ambiguity_reason" in decision).toBe(false);
  });

  it("sets ambiguity_reason on ambiguous decisions only", () => {
    const a = advice({ command: "a", confidence: 0.85, source: "stderr", line: 2, pattern: "hint-colon" });
    const b = advice({ command: "b", confidence: 0.85, source: "stderr", line: 3, pattern: "hint-colon" });
    const selection = selectCandidate([a, b]);
    const decision = buildDecision("ambiguous", selection, [a, b]);
    expect(decision.ambiguity_reason).toBe(
      "equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker"
    );
    expect(decision.candidates[0]?.rank_reason).toContain("hint-colon, stderr line 2");

    const single = selectCandidate([a]);
    const unambiguous = buildDecision("single", single, [a]);
    expect(unambiguous.ambiguity_reason).toBeUndefined();
    expect("ambiguity_reason" in unambiguous).toBe(false);
  });
});
