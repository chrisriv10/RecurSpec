import { describe, expect, it } from "vitest";
import { validateConfigObject } from "../../src/config/schema.js";
import {
  extractWithCustomPattern,
  findUnboundInAdvice,
  findUnboundPlaceholders,
  substitutePlaceholders
} from "../../src/recovery/placeholders.js";
import { renderJUnit } from "../../src/reporting/junit.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";
import { buildRunResult } from "../../src/reporting/summary.js";
import { renderTerminal } from "../../src/reporting/terminal.js";
import type { CaseResult } from "../../src/types/result.js";

describe("findUnboundPlaceholders", () => {
  it("detects <token> and {token} placeholders in order without duplicates", () => {
    expect(findUnboundPlaceholders("git push <remote> <branch> <remote>")).toEqual(["<remote>", "<branch>"]);
    expect(findUnboundPlaceholders("gh repo clone {owner}/{repo}")).toEqual(["{owner}", "{repo}"]);
    expect(findUnboundInAdvice("tool", ["--id={id}", "<target-name>"])).toEqual(["{id}", "<target-name>"]);
  });

  it("ignores bare $VAR and ALL_CAPS words", () => {
    expect(findUnboundPlaceholders("echo $HOME HEAD JSON SCOPES")).toEqual([]);
    expect(findUnboundPlaceholders("acme --token $API_TOKEN")).toEqual([]);
    expect(findUnboundPlaceholders("a < b 2>err")).toEqual([]);
  });
});

describe("substitutePlaceholders", () => {
  it("replaces explicit literal keys including non-bracketed tokens", () => {
    const out = substitutePlaceholders(
      "tool",
      ["push", "<branch>", "--id={id}", "--scopes=SCOPES"],
      "tool push <branch> --id={id} --scopes=SCOPES",
      { "<branch>": "feature/login", "{id}": "42", SCOPES: "read,write" }
    );
    expect(out.substituted).toBe(true);
    expect(out.args).toEqual(["push", "feature/login", "--id=42", "--scopes=read,write"]);
    expect(out.raw).toBe("tool push feature/login --id=42 --scopes=read,write");
  });

  it("matches longest keys first and performs single-pass non-recursive substitution", () => {
    const out = substitutePlaceholders(
      "tool",
      ["<branch-name>", "<branch>", "<a>"],
      "tool <branch-name> <branch> <a>",
      { "<branch>": "short", "<branch-name>": "full-name", "<a>": "<b>", "<b>": "evil" }
    );
    expect(out.args).toEqual(["full-name", "short", "<b>"]);
  });
});

describe("extractWithCustomPattern", () => {
  it("extracts a single deterministic command using capture group 1 or named group", () => {
    const positional = extractWithCustomPattern(
      "",
      "\u001b[31mError\u001b[0m\r\nSUGGESTED_CMD=node fix.mjs --ok\r\n",
      { pattern: "SUGGESTED_CMD=([^\\n]+)" }
    );
    expect(positional).toHaveLength(1);
    expect(positional[0]).toMatchObject({
      command: "node",
      args: ["fix.mjs", "--ok"],
      source: "stderr",
      line: 2,
      pattern: "custom-pattern"
    });

    const named = extractWithCustomPattern(
      "NEXT>> acme init --yes",
      "",
      { pattern: "NEXT>>\\s+(?<cmd>[^\\n]+)", group: "cmd" }
    );
    expect(named).toHaveLength(1);
    expect(named[0]).toMatchObject({ command: "acme", args: ["init", "--yes"], source: "stdout", line: 1 });
  });

  it("returns empty array cleanly on invalid regex or multiline captures", () => {
    expect(extractWithCustomPattern("", "node fix.mjs", { pattern: "([" })).toEqual([]);
    expect(extractWithCustomPattern("", "a\nb", { pattern: "(a\\nb)" })).toEqual([]);
  });
});

describe("recovery placeholder and extract schema validation", () => {
  it("accepts placeholders, onUnboundPlaceholder, and custom extract regex", () => {
    const res = validateConfigObject({
      version: 1,
      cases: [
        {
          name: "p",
          run: { command: "node" },
          recovery: {
            placeholders: { "<branch>": "main", SCOPES: "read" },
            onUnboundPlaceholder: "fail",
            extract: { pattern: "FIX:\\s+(?<cmd>[^\\n]+)", group: "cmd" }
          }
        }
      ]
    });
    expect(res.ok).toBe(true);
  });

  it("rejects invalid regex patterns and group without pattern", () => {
    expect(
      validateConfigObject({
        version: 1,
        cases: [{ name: "p", run: { command: "node" }, recovery: { extract: { pattern: "([" } } }]
      }).ok
    ).toBe(false);

    expect(
      validateConfigObject({
        version: 1,
        cases: [{ name: "p", run: { command: "node" }, recovery: { extract: { group: "cmd" } } }]
      }).ok
    ).toBe(false);
  });
});

describe("UNBOUND_PLACEHOLDER reporting", () => {
  it("renders UNBOUND_PLACEHOLDER cleanly in terminal, JUnit, and Markdown", () => {
    const unbound: CaseResult = {
      name: "unbound-case",
      status: "UNBOUND_PLACEHOLDER",
      durationMs: 50,
      hops: 0,
      originalCommand: "git push",
      initialFailure: null,
      failureMatched: true,
      failureDetail: "Unbound placeholder(s) in recovery command: <remote>, <branch>.",
      extractedAdvice: [],
      selectedAdvice: null,
      recoverySteps: [],
      unboundPlaceholders: ["<remote>", "<branch>"],
      safetyEvaluations: [],
      verification: [],
      verifyOk: false,
      completion: { mode: "retry", verified: false },
      trace: { nodes: [], edges: [], path: ["git push"] },
      warnings: []
    };
    const run = buildRunResult([unbound], []);
    expect(renderTerminal(run)).toContain("UNBOUND PLACEHOLDER");
    expect(renderTerminal(run)).toContain("<remote>, <branch>");
    expect(renderJUnit(run)).toContain("Unbound placeholders: &lt;remote&gt;, &lt;branch&gt;");
    expect(renderMarkdown(run)).toContain("UNBOUND_PLACEHOLDER after 'git push': <remote>, <branch>");
  });
});
