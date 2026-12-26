import { describe, expect, it } from "vitest";
import {
  containsAnsi,
  evaluateCopyPasteSafe,
  stripAnsiLinear,
  stripDiagnosticGutter
} from "../../src/recovery/chrome.js";
import { extractFromStreams } from "../../src/recovery/extractor.js";

describe("stripAnsiLinear", () => {
  it("strips CSI, OSC (BEL and ST), and Fe escape sequences", () => {
    expect(stripAnsiLinear("\u001b[31mError\u001b[0m: boom")).toBe("Error: boom");
    expect(stripAnsiLinear("\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007")).toBe("link");
    expect(stripAnsiLinear("\u001b]0;title\u001b\\body")).toBe("body");
    expect(stripAnsiLinear("a\u001bMb")).toBe("ab");
    expect(stripAnsiLinear("plain text ✓ →")).toBe("plain text ✓ →");
    expect(containsAnsi("\u001b[1mhi\u001b[0m")).toBe(true);
    expect(containsAnsi("plain")).toBe(false);
  });

  it("handles huge unterminated OSC and CSI sequences in linear time", () => {
    const hugeOsc = "\u001b]".repeat(500) + "a".repeat(50000);
    const hugeCsi = "\u001b[".repeat(500) + "1;".repeat(25000);
    const start = Date.now();
    expect(stripAnsiLinear(hugeOsc)).toBe("");
    expect(stripAnsiLinear(hugeCsi)).toBe("");
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe("diagnostic chrome extraction", () => {
  it("strips miette, uv, Rich, and Terraform box-drawing gutters", () => {
    expect(stripDiagnosticGutter("╰─▶ help: run `uv sync`")).toEqual({
      text: "help: run `uv sync`",
      hadChrome: true
    });
    expect(stripDiagnosticGutter("│   help: terraform init")).toEqual({
      text: "help: terraform init",
      hadChrome: true
    });

    const cases = [
      ["╰─▶ help: run `uv sync`", "uv", ["sync"]],
      ["╰─▷ hint: uv add requests", "uv", ["add", "requests"]],
      ["│ tip: acme init --yes", "acme", ["init", "--yes"]],
      ["│   help: terraform init", "terraform", ["init"]],
      ["help: node fix.mjs", "node", ["fix.mjs"]],
      ["tip: node setup.mjs --quiet", "node", ["setup.mjs", "--quiet"]]
    ] as const;

    for (const [line, command, args] of cases) {
      const found = extractFromStreams("", line);
      expect(found.length, line).toBeGreaterThanOrEqual(1);
      expect(found[0]?.command, line).toBe(command);
      expect(found[0]?.args, line).toEqual([...args]);
    }
  });

  it("does not regress plain git prose hint lines", () => {
    expect(extractFromStreams("", "hint: preference for all repositories is recommended")).toEqual([]);
  });
});

describe("evaluateCopyPasteSafe", () => {
  it("passes for clean short commands under COLUMNS=80", () => {
    const stderr = "Error: missing config\nhelp: acme init --yes\n";
    const advice = extractFromStreams("", stderr);
    expect(evaluateCopyPasteSafe(stderr, advice, 80)).toEqual({ ok: true, issues: [] });
  });

  it("flags commands wrapped across column 80, broken backticks, box glyphs, and continuations", () => {
    const wrappedLine = "help: acme deploy --environment production --region us-east-1 --config app-long";
    const wrappedOut = wrappedLine + "\n  --confirm\n";
    const wrappedAdvice = extractFromStreams("", wrappedOut);
    const wrappedRes = evaluateCopyPasteSafe(wrappedOut, wrappedAdvice, 80);
    expect(wrappedRes.ok).toBe(false);
    expect(wrappedRes.issues.join(" ")).toContain("hard-wrapped near column 80");

    const brokenBacktick = "Run `acme deploy --config\nprod.yml`\n";
    const btRes = evaluateCopyPasteSafe(
      brokenBacktick,
      [{ command: "acme", args: ["deploy"], raw: "acme deploy --config", source: "stderr", line: 1, confidence: 0.9, pattern: "test" }],
      80
    );
    expect(btRes.ok).toBe(false);
    expect(btRes.issues.join(" ")).toContain("backtick-quoted command wraps");

    const chromeInside = evaluateCopyPasteSafe(
      "acme init ↩\n",
      [{ command: "acme", args: ["init", "↩"], raw: "acme init ↩", source: "stderr", line: 1, confidence: 0.9, pattern: "test" }],
      80
    );
    expect(chromeInside.ok).toBe(false);
    expect(chromeInside.issues.join(" ")).toContain("box-drawing or wrap glyphs");

    const continued = evaluateCopyPasteSafe(
      "help: acme init \\\n  --yes\n",
      [{ command: "acme", args: ["init"], raw: "acme init \\", source: "stderr", line: 1, confidence: 0.9, pattern: "test" }],
      80
    );
    expect(continued.ok).toBe(false);
    expect(continued.issues.join(" ")).toContain("continuation marker");
  });

  it("does not flag wrapped prose sentences containing inline code spans", () => {
    const npmCiStderr = [
      "npm error code EUSAGE",
      "npm error",
      "npm error The `npm ci` command can only install with an existing package-lock.json or",
      "npm error npm-shrinkwrap.json with lockfileVersion >= 1. Run an install with npm@5 or"
    ].join("\n");
    const directProseEval = evaluateCopyPasteSafe(
      npmCiStderr,
      [{ command: "npm", args: ["ci"], raw: "npm ci", source: "stderr", line: 3, confidence: 0.8, pattern: "inline-backticks" }],
      80
    );
    expect(directProseEval).toEqual({ ok: true, issues: [] });
  });
});
