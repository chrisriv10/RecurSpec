import { describe, expect, it } from "vitest";
import { buildRunResult } from "../../src/reporting/summary.js";
import { renderJson } from "../../src/reporting/json-reporter.js";
import { renderJUnit } from "../../src/reporting/junit.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";
import { renderTerminal } from "../../src/reporting/terminal.js";
import type { CaseResult, RunResult } from "../../src/types/result.js";

function nastyCase(overrides: Partial<CaseResult> & { name: string; status: CaseResult["status"] }): CaseResult {
  return {
    description: undefined,
    tags: undefined,
    durationMs: 100,
    hops: 1,
    originalCommand: "acme deploy",
    initialFailure: {
      command: "acme",
      args: ["deploy", "--msg", "<xml>&\"'"],
      exitCode: 2,
      stdout: "",
      stderr: "line one\nline two  end <tag> & \"quoted\"",
      durationMs: 10,
      timedOut: false,
      cwd: "/tmp/x"
    },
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

const MIXED: CaseResult[] = [
  nastyCase({ name: "donn\u00e9es-\u00e9t\u00e9", status: "PASS" }),
  nastyCase({ name: "pipe|name", status: "TIMEOUT" }),
  nastyCase({ name: "loop<case>", status: "RECOVERY_LOOP" }),
  nastyCase({ name: "blocked&case", status: "BLOCKED_RECOVERY", blockedReason: "nope <because>" }),
  nastyCase({ name: "ambiguous\"case\"", status: "AMBIGUOUS_RECOVERY" }),
  nastyCase({ name: "nofail", status: "NO_FAILURE", failureMatched: false })
];

function build(): RunResult {
  return buildRunResult(MIXED, []);
}

describe("reporter correctness on hostile input", () => {
  it("junit escapes markup, drops illegal control chars, stays well-formed", () => {
    const xml = renderJUnit(build());
    expect(xml.startsWith("<?xml")).toBe(true);
    expect(xml.trimEnd().endsWith("</testsuite>")).toBe(true);
    expect(xml).not.toContain("");
    expect(xml).toContain("loop&lt;case&gt;");
    expect(xml).toContain("blocked&amp;case");
    expect(xml).toContain("&lt;tag&gt; &amp; &quot;quoted&quot;");
    expect((xml.match(/<testcase /g) ?? []).length).toBe(MIXED.length);
    expect(xml).toContain("failures=\"5\"");
  });

  it("junit handles a zero-case run", () => {
    const xml = renderJUnit(buildRunResult([], []));
    expect(xml).toContain("tests=\"0\"");
    expect(xml).toContain("failures=\"0\"");
    expect(xml.trimEnd().endsWith("</testsuite>")).toBe(true);
  });

  it("markdown keeps one row per case even with pipes and newlines", () => {
    const md = renderMarkdown(build());
    const rows = md.split("\n").filter((l) => l.startsWith("| "));
    // header + one row per case (the |---|---| separator starts with "|" not "| ")
    expect(rows.length).toBe(MIXED.length + 1);
    expect(md).toContain("pipe\\|name");
    expect(md).not.toContain("<tag>");
  });

  it("json is stable and round-trips", () => {
    const result = build();
    expect(renderJson(result)).toBe(renderJson(result));
    const parsed = JSON.parse(renderJson(result)) as RunResult;
    expect(parsed.cases).toHaveLength(MIXED.length);
    expect(parsed.cases.map((c) => c.status)).toContain("AMBIGUOUS_RECOVERY");
    expect(parsed.summary.byStatus["TIMEOUT"]).toBe(1);
  });

  it("terminal renders every status without throwing", () => {
    const text = renderTerminal(build(), { verbose: true, version: "0.1.0" });
    for (const status of ["TIMEOUT", "RECOVERY_LOOP", "BLOCKED_RECOVERY", "AMBIGUOUS_RECOVERY", "NO_FAILURE"]) {
      expect(text).toContain("Status: " + status);
    }
    expect(text).toContain("Recovery path:");
  });

  it("verbose mode explains safety verdicts per candidate", () => {
    const evaluated = nastyCase({
      name: "eval",
      status: "BLOCKED_RECOVERY",
      blockedReason: "nope",
      safetyEvaluations: [
        { command: "bad", args: ["x"], verdict: "blocked", reason: " shell chaining is not allowed".trim(), source: "stderr", line: 2, pattern: "hint-colon" },
        { command: "git", args: ["config", "x"], verdict: "allowed", reason: "passes safety policy (shell: disabled)" }
      ]
    });
    const text = renderTerminal(buildRunResult([evaluated], []), { verbose: true });
    expect(text).toContain("Recovery candidates:");
    expect(text).toContain("source: stderr line 2 (hint)");
    expect(text).toContain("safety: blocked - shell chaining is not allowed");
    expect(text).toContain("source: explicit step");
    expect(text).toContain("safety: allowed - passes safety policy (shell: disabled)");
  });

  it("keeps safety verdicts alongside decision candidates", () => {
    const blocked = nastyCase({
      name: "blocked-with-decision",
      status: "BLOCKED_RECOVERY",
      blockedReason: "shell chaining is not allowed",
      decision: {
        kind: "single",
        evidence: "one executable candidate",
        candidates: [
          {
            command: "bad",
            args: ["x"],
            source: "stderr",
            line: 2,
            pattern: "hint-colon",
            confidence: 0.75,
            rank: 1,
            selected: true,
            reason: "selected as the highest-ranked executable advice"
          }
        ]
      },
      safetyEvaluations: [
        {
          command: "bad",
          args: ["x"],
          verdict: "blocked",
          reason: "shell chaining is not allowed",
          source: "stderr",
          line: 2,
          pattern: "hint-colon"
        }
      ]
    });
    const text = renderTerminal(buildRunResult([blocked], []), { verbose: true });
    expect(text).toContain("ranking: selected as the highest-ranked executable advice");
    expect(text).toContain("Safety evaluations:");
    expect(text).toContain("safety: blocked - shell chaining is not allowed");
  });

  it("stays quiet without verbose", () => {
    const evaluated = nastyCase({ name: "eval", status: "BLOCKED_RECOVERY", safetyEvaluations: [] });
    expect(renderTerminal(buildRunResult([evaluated], []))).not.toContain("Recovery candidates:");
  });

  it("numbers ambiguous candidates with confidence and source", () => {
    const ambiguous = nastyCase({
      name: "amb",
      status: "AMBIGUOUS_RECOVERY",
      extractedAdvice: [
        { command: "git", args: ["config", "a"], raw: "git config a", source: "stderr", line: 5, confidence: 0.75, pattern: "hint-colon" },
        { command: "git", args: ["config", "b"], raw: "git config b", source: "stderr", line: 6, confidence: 0.75, pattern: "hint-colon" }
      ]
    });
    const text = renderTerminal(buildRunResult([ambiguous], []));
    expect(text).toContain("2 equally plausible recovery instructions:");
    expect(text).toContain("1. git config a");
    expect(text).toContain("confidence: 0.75, source: stderr line 5 (hint)");
    expect(text).toContain("RecurSpec will not guess between equally ranked recovery paths.");
  });

  it("markdown preserves table cell escaping for hostile ambiguous candidates", () => {
    const hostile = nastyCase({
      name: "hostile-amb",
      status: "AMBIGUOUS_RECOVERY",
      originalCommand: "acme test",
      extractedAdvice: [
        { command: "echo", args: ["pipe|inside", "and `backtick`"], raw: "echo pipe|inside and `backtick`", source: "stderr", line: 1, confidence: 0.9, pattern: "hint-colon" },
        { command: "echo", args: ["line\nbreak"], raw: "echo line\nbreak", source: "stderr", line: 2, confidence: 0.9, pattern: "hint-colon" }
      ]
    });
    const md = renderMarkdown(buildRunResult([hostile], []));
    const rows = md.split("\n").filter((l) => l.startsWith("| "));
    // header + 1 case row
    expect(rows.length).toBe(2);
    expect(md).toContain("pipe\\|inside");
    expect(md).toContain("'backtick'");
    expect(md).toContain("line<br/>break");
  });

  it("markdown caps ambiguous candidates when exceeding limit", () => {
    const manyCandidates = Array.from({ length: 8 }, (_, i) => ({
      command: "step",
      args: [String(i + 1)],
      raw: `step ${i + 1}`,
      source: "stderr" as const,
      line: i + 1,
      confidence: 0.8,
      pattern: "hint-colon"
    }));
    const capped = nastyCase({
      name: "capped-amb",
      status: "AMBIGUOUS_RECOVERY",
      originalCommand: "run",
      extractedAdvice: manyCandidates
    });
    const md = renderMarkdown(buildRunResult([capped], []));
    expect(md).toContain("'step 1'");
    expect(md).toContain("'step 5'");
    expect(md).not.toContain("'step 6'");
    expect(md).toContain("(+3 more)");
  });

  it("junit and markdown escape hostile characters in commands, reasons, and ambiguity_reason", () => {
    const hostileDecision = nastyCase({
      name: "hostile-decision",
      status: "AMBIGUOUS_RECOVERY",
      originalCommand: "acme <run>",
      extractedAdvice: [
        { command: "cmd", args: ["<arg>&\"x\""], raw: "cmd <arg>&\"x\"", source: "stderr", line: 1, confidence: 0.85, pattern: "hint-colon" }
      ],
      recoverySteps: [
        { command: "fix", args: ["--flag=<v>&\"q\""], exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false, cwd: "/tmp/x" }
      ],
      decision: {
        kind: "ambiguous",
        evidence: "alt <one> & \"two\"",
        ambiguity_reason: "tie | `tick`\n<bad>&\"quoted\"",
        candidates: [
          {
            command: "cmd",
            args: ["<arg>&\"x\""],
            source: "stderr",
            line: 1,
            pattern: "hint-colon",
            confidence: 0.85,
            rank: 1,
            selected: false,
            reason: "reason <x>&\"y\"",
            rank_reason: "hint-colon, stderr line 1; <rank>"
          }
        ]
      }
    });
    const xml = renderJUnit(buildRunResult([hostileDecision], []));
    expect(xml).toContain("Recovery chain: acme &lt;run&gt; -&gt; fix --flag=&lt;v&gt;&amp;&quot;q&quot;");
    expect(xml).toContain("Recovery decision: ambiguous - alt &lt;one&gt; &amp; &quot;two&quot;");
    expect(xml).toContain("Ambiguity: tie | `tick`\n&lt;bad&gt;&amp;&quot;quoted&quot;");
    expect(xml).toContain("Candidate rejected: cmd &lt;arg&gt;&amp;&quot;x&quot; (reason &lt;x&gt;&amp;&quot;y&quot;)");

    const md = renderMarkdown(buildRunResult([hostileDecision], []));
    expect(md).toContain("tie \\| 'tick'<br/><bad>&\"quoted\"");
  });
});

