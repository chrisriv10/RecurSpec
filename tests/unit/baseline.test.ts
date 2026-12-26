import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  diffAgainstBaseline,
  hasActionableRegression,
  loadBaselineReport,
  renderBaselineMarkdown,
  renderBaselineTerminal
} from "../../src/reporting/baseline.js";
import { buildRunResult } from "../../src/reporting/summary.js";
import { renderTerminal } from "../../src/reporting/terminal.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";
import type { CaseResult } from "../../src/types/result.js";

function stubCase(overrides: Partial<CaseResult> & { name: string; status: CaseResult["status"] }): CaseResult {
  return {
    durationMs: 10,
    hops: 1,
    originalCommand: "tool",
    initialFailure: null,
    failureMatched: true,
    extractedAdvice: [],
    selectedAdvice: null,
    recoverySteps: [],
    safetyEvaluations: [],
    verification: [],
    verifyOk: overrides.status === "PASS",
    completion: { mode: "retry", verified: overrides.status === "PASS" },
    trace: { nodes: [], edges: [], path: [] },
    warnings: [],
    ...overrides
  };
}

describe("baseline diffing and knownBroken summary accounting", () => {
  it("classifies regressions, resolved cases, unchanged failures, new, and removed cases", () => {
    const baseline = buildRunResult(
      [
        stubCase({ name: "was-pass-now-fail", status: "PASS" }),
        stubCase({ name: "was-fail-now-pass", status: "RECOVERY_DEAD_END" }),
        stubCase({ name: "still-failing", status: "NO_RECOVERY_ADVICE" }),
        stubCase({ name: "removed-case", status: "PASS" })
      ],
      []
    );
    const current = buildRunResult(
      [
        stubCase({ name: "was-pass-now-fail", status: "VERIFY_FAILED" }),
        stubCase({ name: "was-fail-now-pass", status: "PASS" }),
        stubCase({ name: "still-failing", status: "NO_RECOVERY_ADVICE" }),
        stubCase({ name: "new-pass", status: "PASS" }),
        stubCase({ name: "new-known-broken", status: "BLOCKED_RECOVERY", knownBroken: true })
      ],
      []
    );
    const diff = diffAgainstBaseline(current, baseline, "baseline.json");
    expect(diff.regressions).toEqual([
      { name: "was-pass-now-fail", previousStatus: "PASS", currentStatus: "VERIFY_FAILED" }
    ]);
    expect(diff.resolved).toEqual([
      { name: "was-fail-now-pass", previousStatus: "RECOVERY_DEAD_END", currentStatus: "PASS" }
    ]);
    expect(diff.unchangedFailures).toEqual([
      { name: "still-failing", previousStatus: "NO_RECOVERY_ADVICE", currentStatus: "NO_RECOVERY_ADVICE" }
    ]);
    expect(diff.newCases).toHaveLength(2);
    expect(diff.removedCases).toEqual([{ name: "removed-case", previousStatus: "PASS" }]);
    expect(hasActionableRegression(diff)).toBe(true);

    const terminal = renderBaselineTerminal(diff);
    expect(terminal).toContain("1 regression(s), 1 resolved, 1 unchanged failure(s)");
    const md = renderBaselineMarkdown(diff);
    expect(md).toContain("### Baseline Comparison");
    expect(md).toContain("Regression: `was-pass-now-fail`");
    expect(md).toContain("Resolved: `was-fail-now-pass`");
  });

  it("ignores unchanged failures and knownBroken regressions under hasActionableRegression", () => {
    const baseline = buildRunResult(
      [
        stubCase({ name: "legacy", status: "RECOVERY_DEAD_END" }),
        stubCase({ name: "tracked", status: "PASS" })
      ],
      []
    );
    const current = buildRunResult(
      [
        stubCase({ name: "legacy", status: "RECOVERY_DEAD_END" }),
        stubCase({ name: "tracked", status: "NO_RECOVERY_ADVICE", knownBroken: true })
      ],
      []
    );
    const diff = diffAgainstBaseline(current, baseline, "baseline.json");
    expect(hasActionableRegression(diff)).toBe(false);
    expect(current.summary.knownBrokenFailed).toBe(1);
    expect(current.summary.unexpectedPasses).toBe(0);
    expect(current.summary.failed).toBe(2);
  });

  it("tracks unexpected passes for knownBroken cases and warns in summary/reporters", () => {
    const result = buildRunResult(
      [stubCase({ name: "fixed-legacy", status: "PASS", knownBroken: true })],
      []
    );
    expect(result.summary.unexpectedPasses).toBe(1);
    expect(result.summary.knownBrokenFailed).toBe(0);
    expect(result.warnings.some((w) => w.includes("fixed-legacy") && w.includes("knownBroken"))).toBe(true);

    const term = renderTerminal(result);
    expect(term).toContain("1 unexpected pass(es) (marked knownBroken)");

    result.baseline = diffAgainstBaseline(result, result, "prev.json");
    expect(renderMarkdown(result)).toContain("### Baseline Comparison");
  });

  it("loads valid baseline JSON reports and rejects missing or invalid files", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rs-baseline-"));
    try {
      const valid = path.join(dir, "ok.json");
      await writeFile(
        valid,
        JSON.stringify(buildRunResult([stubCase({ name: "a", status: "PASS" })], [])),
        "utf8"
      );
      const loaded = await loadBaselineReport(valid);
      expect(loaded.cases[0]?.name).toBe("a");

      const badShape = path.join(dir, "bad.json");
      await writeFile(badShape, JSON.stringify({ version: 2, cases: [] }), "utf8");
      await expect(loadBaselineReport(badShape)).rejects.toThrow(/Invalid baseline report/);

      await expect(loadBaselineReport(path.join(dir, "missing.json"))).rejects.toThrow(/Could not read/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
