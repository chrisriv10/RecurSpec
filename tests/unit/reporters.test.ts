import { describe, expect, it } from "vitest";
import { buildRunResult } from "../../src/reporting/summary.js";
import { renderJson } from "../../src/reporting/json-reporter.js";
import { renderJUnit } from "../../src/reporting/junit.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";
import { renderTerminal } from "../../src/reporting/terminal.js";
import type { CaseResult } from "../../src/types/result.js";

function stubCase(overrides: Partial<CaseResult> & { name: string; status: CaseResult["status"] }): CaseResult {
  return {
    description: undefined,
    tags: undefined,
    durationMs: 100,
    hops: 1,
    originalCommand: "acme deploy",
    initialFailure: null,
    failureMatched: true,
    failureDetail: undefined,
    extractedAdvice: [],
    selectedAdvice: null,
    recoverySteps: [],
    blockedReason: undefined,
    verification: [],
    completion: { mode: "retry", verified: true },
    safetyEvaluations: [],
    verifyOk: true,
    trace: { nodes: [], edges: [], path: ["acme deploy"] },
    warnings: [],
    workspace: undefined,
    error: undefined,
    ...overrides
  };
}

const passing = stubCase({ name: "ok-case", status: "PASS", hops: 1, durationMs: 182 });
const failing = stubCase({
  name: "bad-case",
  status: "RECOVERY_DEAD_END",
  hops: 1,
  durationMs: 441,
  failureDetail: "still broken"
});

describe("reporters", () => {
  it("json output preserves exact status codes", () => {
    const result = buildRunResult([passing, failing], []);
    const parsed = JSON.parse(renderJson(result)) as { cases: Array<{ status: string }> };
    expect(parsed.cases.map((c) => c.status)).toEqual(["PASS", "RECOVERY_DEAD_END"]);
    expect(parsed).toHaveProperty("summary");
    expect(parsed).toHaveProperty("version", 1);
  });

  it("junit marks failures as failed test cases", () => {
    const result = buildRunResult([passing, failing], []);
    const xml = renderJUnit(result);
    expect(xml).toContain("<testsuite");
    expect(xml).toContain("failures=\"1\"");
    expect(xml).toContain("bad-case");
    expect(xml).toContain("RECOVERY_DEAD_END");
  });

  it("markdown renders a result table", () => {
    const result = buildRunResult([passing, failing], []);
    const md = renderMarkdown(result);
    expect(md).toContain("| Result | Case | Recovery |");
    expect(md).toContain("ok-case");
  });

  it("markdown renders ambiguous candidate commands in the recovery cell", () => {
    const ambiguous = stubCase({
      name: "ambiguous-case",
      status: "AMBIGUOUS_RECOVERY",
      originalCommand: "acme sync",
      extractedAdvice: [
        { command: "git", args: ["checkout", "main"], raw: "git checkout main", source: "stderr", line: 2, confidence: 0.8, pattern: "hint-colon" },
        { command: "git", args: ["switch", "main"], raw: "git switch main", source: "stderr", line: 3, confidence: 0.8, pattern: "hint-colon" }
      ],
      decision: {
        kind: "ambiguous",
        evidence: "three exclusive options",
        candidates: []
      }
    });
    const md = renderMarkdown(buildRunResult([ambiguous], []));
    expect(md).toContain("| ❌ | ambiguous-case |");
    expect(md).toContain("AMBIGUOUS_RECOVERY after 'acme sync': 'git checkout main', 'git switch main'");
    expect(md).toContain("three exclusive options");
  });

  it("markdown surfaces ambiguity_reason when evidence is absent", () => {
    const ambiguous = stubCase({
      name: "tie-case",
      status: "AMBIGUOUS_RECOVERY",
      originalCommand: "acme sync",
      extractedAdvice: [
        { command: "acme", args: ["a"], raw: "acme a", source: "stderr", line: 2, confidence: 0.85, pattern: "hint-colon" },
        { command: "acme", args: ["b"], raw: "acme b", source: "stderr", line: 3, confidence: 0.85, pattern: "hint-colon" }
      ],
      decision: {
        kind: "ambiguous",
        ambiguity_reason: "equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker",
        candidates: []
      }
    });
    const md = renderMarkdown(buildRunResult([ambiguous], []));
    expect(md).toContain("equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker");
  });

  it("json preserves additive rank_reason and ambiguity_reason fields", () => {
    const ambiguous = stubCase({
      name: "json-rationale",
      status: "AMBIGUOUS_RECOVERY",
      decision: {
        kind: "ambiguous",
        ambiguity_reason: "equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker",
        candidates: [
          {
            command: "acme",
            args: ["a"],
            source: "stderr",
            line: 7,
            pattern: "hint-colon",
            confidence: 0.85,
            rank: 1,
            selected: false,
            reason: "confidence 0.85; stderr preferred. not executed",
            rank_reason: "hint-colon, stderr line 7; confidence 0.85; stderr preferred"
          }
        ]
      }
    });
    const parsed = JSON.parse(renderJson(buildRunResult([ambiguous], []))) as {
      cases: Array<{ decision?: { ambiguity_reason?: string; candidates: Array<{ rank_reason?: string }> } }>;
    };
    expect(parsed.cases[0]?.decision?.ambiguity_reason).toBe(
      "equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker"
    );
    expect(parsed.cases[0]?.decision?.candidates[0]?.rank_reason).toBe(
      "hint-colon, stderr line 7; confidence 0.85; stderr preferred"
    );
  });

  it("junit failures include completion mode, recovery chain, and decision evidence", () => {
    const failedSequence = stubCase({
      name: "sequence-case",
      status: "RECOVERY_COMMAND_FAILED",
      originalCommand: "git commit -m test",
      completion: { mode: "retry", verified: false },
      recoverySteps: [
        {
          command: "git",
          args: ["config", "user.email", "a@b.c"],
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 1,
          timedOut: false,
          cwd: "/tmp/x"
        }
      ],
      decision: {
        kind: "sequence",
        evidence: "commands listed after a bare Run label",
        candidates: [
          {
            command: "git",
            args: ["config", "user.name", "A"],
            source: "stderr",
            line: 8,
            pattern: "run-continuation",
            confidence: 0.8,
            rank: 2,
            selected: false,
            reason: "confidence 0.80. not executed: sequence failed"
          }
        ]
      }
    });
    const xml = renderJUnit(buildRunResult([failedSequence], []));
    expect(xml).toContain("Completion: retry (verified: false)");
    expect(xml).toContain("Recovery chain: git commit -m test -&gt; git config user.email a@b.c");
    expect(xml).toContain("Recovery decision: sequence - commands listed after a bare Run label");
    expect(xml).toContain("Candidate rejected: git config user.name A");

    const text = renderTerminal(buildRunResult([failedSequence], []), { version: "0.1.0", verbose: true });
    expect(text).toContain("evidence: commands listed after a bare Run label");
    expect(text).toContain("2. git config user.name A");
    expect(text).toContain("ranking: confidence 0.80");
  });

  it("junit includes ordered recovery steps, goal/custom completion mode, and ambiguity_reason", () => {
    const goalFailed = stubCase({
      name: "goal-chain",
      status: "VERIFY_FAILED",
      originalCommand: "acme init",
      completion: { mode: "goal", verified: false },
      recoverySteps: [
        { command: "step-one", args: ["--a"], exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false, cwd: "/tmp/x" },
        { command: "step-two", args: ["--b"], exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false, cwd: "/tmp/x" }
      ],
      decision: {
        kind: "ambiguous",
        ambiguity_reason: "equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker",
        candidates: []
      }
    });
    const xml = renderJUnit(buildRunResult([goalFailed], []));
    expect(xml).toContain("Completion: goal (verified: false)");
    expect(xml).toContain("Recovery chain: acme init -&gt; step-one --a -&gt; step-two --b");
    expect(xml).toContain("Ambiguity: equally confident candidates (0.85 vs 0.85) with no decisive tie-breaker");

    const customFailed = stubCase({
      name: "custom-fail",
      status: "VERIFY_FAILED",
      completion: { mode: "custom", verified: false }
    });
    expect(renderJUnit(buildRunResult([customFailed], []))).toContain("Completion: custom (verified: false)");
  });

  it("renders UTF-8 status marks and recovery arrows in the terminal", () => {
    const recovered = stubCase({
      name: "deploy",
      status: "PASS",
      recoverySteps: [
        { command: "acme", args: ["login"], exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false, cwd: "/tmp/x" }
      ]
    });
    const text = renderTerminal(buildRunResult([recovered, failing], []));
    expect(text).toContain("✓ deploy");
    expect(text).toContain("✗ bad-case");
    expect(text).toContain("  acme deploy → acme login → acme deploy");
    expect(text).not.toMatch(/\u00e2(?:\u0153|\u2020)/);
  });

  it("terminal output groups failures with status", () => {
    const result = buildRunResult([passing, failing], []);
    const text = renderTerminal(result, { version: "0.1.0" });
    expect(text).toContain("1 recovery contracts".replace("1", "2"));
    expect(text).toContain("Status: RECOVERY_DEAD_END");
  });

  it.each([
    { hops: [], median: null },
    { hops: [2], median: 2 },
    { hops: [3, 1, 2], median: 2 },
    { hops: [1, 2], median: 1.5 },
    { hops: [4, 1, 2, 3], median: 2.5 }
  ])("summary reports median $median for passing hops $hops", ({ hops, median }) => {
    const cases = hops.map((count) => ({ ...passing, hops: count }));
    const { summary } = buildRunResult([...cases, failing], []);
    expect(summary.hops.median).toBe(median);
    expect(summary.hops.values).toEqual(hops);
  });

  it("summary computes recovery rate over valid failure states only", () => {
    const invalid = stubCase({ name: "no-fail", status: "NO_FAILURE", failureMatched: false });
    const result = buildRunResult([passing, invalid], []);
    expect(result.summary.recoveryRate).toBe(100);
    const empty = buildRunResult([invalid], []);
    expect(empty.summary.recoveryRate).toBeNull();
  });

  it("terminal surfaces ambiguity_reason, falls back to evidence, and shows rank_reason when verbose", () => {
    const advice = [
      { command: "git", args: ["checkout", "main"], raw: "git checkout main", source: "stderr", line: 2, confidence: 0.85, pattern: "hint-colon" },
      { command: "git", args: ["switch", "main"], raw: "git switch main", source: "stderr", line: 3, confidence: 0.85, pattern: "hint-colon" }
    ];
    const candidate = {
      command: "git", args: ["checkout", "main"], source: "stderr", line: 2,
      pattern: "hint-colon", confidence: 0.85, rank: 1, selected: false,
      reason: "confidence 0.85", rank_reason: "hint-colon, stderr line 2; confidence 0.85"
    };
    const withReason = stubCase({
      name: "ambiguous-reason", status: "AMBIGUOUS_RECOVERY", extractedAdvice: advice,
      decision: { kind: "ambiguous", evidence: "fallback evidence", ambiguity_reason: "equally confident candidates (0.85 vs 0.85)", candidates: [candidate] }
    });
    const text = renderTerminal(buildRunResult([withReason], []), { version: "0.1.0", verbose: true });
    expect(text).toContain("Why execution was refused: equally confident candidates (0.85 vs 0.85).");
    expect(text).toContain("ranking: confidence 0.85");
    expect(text).toContain("rank_reason: hint-colon, stderr line 2; confidence 0.85");

    const evidenceOnly = stubCase({
      name: "ambiguous-evidence", status: "AMBIGUOUS_RECOVERY", extractedAdvice: advice,
      decision: { kind: "ambiguous", evidence: "three exclusive options", candidates: [] }
    });
    expect(renderTerminal(buildRunResult([evidenceOnly], []), { version: "0.1.0" }))
      .toContain("Why execution was refused: three exclusive options.");

    const neither = stubCase({
      name: "ambiguous-neither", status: "AMBIGUOUS_RECOVERY", extractedAdvice: advice,
      decision: { kind: "ambiguous", candidates: [] }
    });
    expect(renderTerminal(buildRunResult([neither], []), { version: "0.1.0" }))
      .not.toContain("Why execution was refused:");
  });
});
