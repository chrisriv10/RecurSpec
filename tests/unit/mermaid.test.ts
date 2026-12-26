import { describe, expect, it } from "vitest";
import { buildCasePlan } from "../../src/planning/plan.js";
import {
  MAX_MERMAID_EDGES,
  escapeMermaidLabel,
  renderMermaidBlock,
  renderPlanMermaid,
  renderTraceMermaid
} from "../../src/reporting/mermaid.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";
import { buildRunResult } from "../../src/reporting/summary.js";
import type { CaseResult } from "../../src/types/result.js";

describe("mermaid recovery graphs", () => {
  it("escapes hostile characters, neutralizes directives, and redacts secrets", () => {
    const secret = "tok-super-secret-999";
    const escaped = escapeMermaidLabel(
      `line1\n"quoted" <tag> [arr] ; | %%{init:evil}%% ${secret}`,
      { secrets: ["M_SECRET"], env: { M_SECRET: secret } }
    );
    expect(escaped).not.toContain("\n");
    expect(escaped).not.toContain('"');
    expect(escaped).not.toContain("<");
    expect(escaped).not.toContain(">");
    expect(escaped).not.toContain("[");
    expect(escaped).not.toContain("]");
    expect(escaped).not.toContain("|");
    expect(escaped).not.toContain("%%");
    expect(escaped).toContain("#quot;quoted#quot;");
    expect(escaped).toContain("&lt;tag&gt;");
    expect(escaped).toContain("&#91;arr&#93;");
    expect(escaped).toContain("&#59;");
    expect(escaped).toContain("&#124;");
    // No raw unescaped semicolons outside Mermaid/HTML entities.
    expect(escaped.replace(/(?:&(?:amp|lt|gt|#91|#93|#59|#124);|#quot;)/g, "")).not.toContain(";");
    expect(escaped).not.toContain(secret);
    expect(escaped).toContain("***");
  });

  it("caps edges safely below GitHub's 500-edge limit with a truncation note", () => {
    const edges = Array.from({ length: 520 }, (_, i) => ({
      from: "n" + i,
      to: "n" + (i + 1),
      label: "step " + i
    }));
    const nodes = Array.from({ length: 521 }, (_, i) => ({
      id: "n" + i,
      kind: "command" as const,
      label: "Node " + i
    }));
    const res = renderTraceMermaid({ nodes, edges, path: [] });
    expect(MAX_MERMAID_EDGES).toBeLessThan(500);
    expect(res.truncated).toBe(true);
    expect(res.edgeCount).toBe(MAX_MERMAID_EDGES);
    expect(res.totalEdges).toBe(520);
    expect(res.chart).toContain("flowchart LR");
    expect(res.chart).toContain("Graph truncated: showing " + MAX_MERMAID_EDGES + " of 520 edges");
    const block = renderMermaidBlock(res);
    expect(block).toContain("```mermaid");
    expect(block).toContain("_Graph truncated:");
  });

  it("renders planned recovery flows cleanly for retry, goal, and explicit steps", () => {
    const retryPlan = buildCasePlan(
      { version: 1, cases: [{ name: "r", run: { command: "tool", args: ["deploy"] } }] },
      { name: "r", run: { command: "tool", args: ["deploy"] } }
    );
    const retryGraph = renderPlanMermaid(retryPlan);
    expect(retryGraph.chart).toContain("flowchart LR");
    expect(retryGraph.chart).toContain("Run: tool deploy");
    expect(retryGraph.chart).toContain("Retry original command");
    expect(retryGraph.chart).toContain("PASS");

    const explicitPlan = buildCasePlan(
      {
        version: 1,
        cases: [
          {
            name: "g",
            run: { command: "tool" },
            recovery: { steps: [{ command: "fix", args: ["--a"] }] },
            verify: { mode: "goal", files: { exists: ["ok.txt"] } }
          }
        ]
      },
      {
        name: "g",
        run: { command: "tool" },
        recovery: { steps: [{ command: "fix", args: ["--a"] }] },
        verify: { mode: "goal", files: { exists: ["ok.txt"] } }
      }
    );
    const goalGraph = renderPlanMermaid(explicitPlan);
    expect(goalGraph.chart).toContain("Step 1: fix --a");
    expect(goalGraph.chart).toContain("Verify goal state");
  });

  it("embeds Mermaid trace and escaped <details> blocks in Markdown for failures", () => {
    const failed: CaseResult = {
      name: "bad<case>",
      status: "RECOVERY_LOOP",
      durationMs: 50,
      hops: 2,
      originalCommand: "tool run",
      initialFailure: {
        command: "tool",
        args: ["run"],
        exitCode: 1,
        stdout: "",
        stderr: "boom\n```\nfake fence",
        durationMs: 10,
        timedOut: false,
        cwd: "."
      },
      failureMatched: true,
      extractedAdvice: [],
      selectedAdvice: null,
      recoverySteps: [],
      safetyEvaluations: [],
      verification: [],
      verifyOk: false,
      completion: { mode: "retry", verified: false },
      trace: {
        nodes: [
          { id: "a", kind: "command", label: "tool run" },
          { id: "b", kind: "outcome", label: "RECOVERY_LOOP" }
        ],
        edges: [{ from: "a", to: "b", label: "repeated" }],
        path: ["tool run", "RECOVERY_LOOP"]
      },
      warnings: []
    };
    const md = renderMarkdown(buildRunResult([failed], []));
    expect(md).toContain("<details>");
    expect(md).toContain("<summary>Trace: bad&lt;case&gt; (RECOVERY_LOOP)</summary>");
    expect(md).toContain("```mermaid");
    expect(md).toContain("flowchart LR");
    expect(md).toContain("'''\nfake fence");
  });
});
