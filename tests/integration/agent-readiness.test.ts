import { describe, expect, it } from "vitest";
import { renderJUnit } from "../../src/reporting/junit.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";
import { buildRunResult } from "../../src/reporting/summary.js";
import { renderTerminal } from "../../src/reporting/terminal.js";
import { runSingleCase } from "../helpers/acme.js";

function scriptCase(name: string, script: string, overrides: object = {}) {
  return {
    name,
    workspace: { write: { "tool.mjs": script } },
    run: { command: process.execPath, args: ["tool.mjs", "run"] },
    failure: { exitCode: "nonzero" as const },
    ...overrides
  };
}

describe("structured JSON error contracts", () => {
  it("supports next/suggestion/fix fields and custom dot-path mappings", async () => {
    const script =
      'import fs from "node:fs";\n' +
      'const cmd = process.argv[2];\n' +
      'if (cmd === "fix") { fs.writeFileSync("ok", "1"); process.exit(0); }\n' +
      'if (fs.existsSync("ok")) process.exit(0);\n' +
      'process.stderr.write(JSON.stringify({ next: "node tool.mjs fix" }) + "\\n");\n' +
      "process.exit(2);\n";
    const res = await runSingleCase(
      scriptCase("structured-next", script, {
        recovery: { source: "structured", format: "json", structured: { stdoutClean: true } },
        verify: { mode: "retry", exitCode: 0 }
      })
    );
    expect(res.status).toBe("PASS");
    expect(res.verification.some((v) => v.kind === "structured.stdoutClean" && v.ok)).toBe(true);

    const customScript =
      'import fs from "node:fs";\n' +
      'const cmd = process.argv[2];\n' +
      'if (cmd === "repair") { fs.writeFileSync("ok", "1"); process.exit(0); }\n' +
      'if (fs.existsSync("ok")) process.exit(0);\n' +
      'process.stderr.write(JSON.stringify({ err: { action: "node tool.mjs repair" } }) + "\\n");\n' +
      "process.exit(2);\n";
    const customRes = await runSingleCase(
      scriptCase("structured-custom-field", customScript, {
        recovery: { source: "structured", format: "json", structured: { nextField: "err.action" } },
        verify: { mode: "retry", exitCode: 0 }
      })
    );
    expect(customRes.status).toBe("PASS");
  });

  it("halts cleanly with USER_ACTION_REQUIRED when userActionRequired is true", async () => {
    const script =
      'process.stderr.write(JSON.stringify({ message: "Approve SSO login in browser", userActionRequired: true, next: "node tool.mjs never" }) + "\\n");\n' +
      "process.exit(2);\n";
    const res = await runSingleCase(
      scriptCase("structured-uar", script, {
        recovery: { source: "structured", format: "json" }
      })
    );
    expect(res.status).toBe("USER_ACTION_REQUIRED");
    expect(res.recoverySteps).toHaveLength(0);
    expect(res.failureDetail).toContain("Approve SSO login in browser");

    const run = buildRunResult([res], []);
    expect(renderTerminal(run)).toContain("USER ACTION REQUIRED");
    expect(renderJUnit(run)).toContain("USER_ACTION_REQUIRED");
    expect(renderMarkdown(run)).toContain("USER_ACTION_REQUIRED");
  });

  it("verifies retryable: true contract with and without recovery advice", async () => {
    const transientScript =
      'import fs from "node:fs";\n' +
      'if (fs.existsSync("seen")) process.exit(0);\n' +
      'fs.writeFileSync("seen", "1");\n' +
      'process.stderr.write(JSON.stringify({ retryable: true }) + "\\n");\n' +
      "process.exit(2);\n";
    const pass = await runSingleCase(
      scriptCase("retryable-pass", transientScript, {
        recovery: { source: "structured", format: "json", structured: { expectRetryable: true } },
        verify: { mode: "retry", exitCode: 0 }
      })
    );
    expect(pass.status).toBe("PASS");
    expect(pass.verification.some((v) => v.kind === "structured.retryable" && v.ok)).toBe(true);

    const nonRetryableScript =
      'process.stderr.write(JSON.stringify({ retryable: false, next: "node tool.mjs fix" }) + "\\n");\n' +
      "process.exit(2);\n";
    const fail = await runSingleCase(
      scriptCase("retryable-fail", nonRetryableScript, {
        recovery: { source: "structured", format: "json", structured: { expectRetryable: true } }
      })
    );
    expect(fail.status).toBe("VERIFY_FAILED");
    expect(fail.recoverySteps).toHaveLength(0);
    expect(fail.verification.some((v) => v.kind === "structured.retryable" && !v.ok)).toBe(true);
  });

  it("enforces stdoutClean for both stderr JSON and stdout JSON payloads", async () => {
    const dirtyStderrJson =
      'process.stdout.write("stray banner\\n");\n' +
      'process.stderr.write(JSON.stringify({ next: "node tool.mjs fix" }) + "\\n");\n' +
      "process.exit(2);\n";
    const stderrFail = await runSingleCase(
      scriptCase("stdout-clean-stderr-dirty", dirtyStderrJson, {
        recovery: { source: "structured", format: "json", structured: { stdoutClean: true } }
      })
    );
    expect(stderrFail.verification.some((v) => v.kind === "structured.stdoutClean" && !v.ok)).toBe(true);

    const dirtyStdoutJson =
      'process.stdout.write("DEBUG banner\\n" + JSON.stringify({ next: "node tool.mjs fix" }) + "\\n");\n' +
      "process.exit(2);\n";
    const stdoutFail = await runSingleCase(
      scriptCase("stdout-clean-stdout-dirty", dirtyStdoutJson, {
        recovery: { source: "structured", format: "json", structured: { stdoutClean: true } }
      })
    );
    expect(stdoutFail.verification.some((v) => v.kind === "structured.stdoutClean" && !v.ok)).toBe(true);

    const cleanStdoutJson =
      'import fs from "node:fs";\n' +
      'if (process.argv[2] === "fix") { fs.writeFileSync("ok", "1"); process.exit(0); }\n' +
      'if (fs.existsSync("ok")) process.exit(0);\n' +
      'process.stdout.write(JSON.stringify({ suggestion: "node tool.mjs fix" }) + "\\n");\n' +
      "process.exit(2);\n";
    const stdoutPass = await runSingleCase(
      scriptCase("stdout-clean-stdout-ok", cleanStdoutJson, {
        recovery: { source: "structured", format: "json", structured: { stdoutClean: true } },
        verify: { mode: "retry", exitCode: 0 }
      })
    );
    expect(stdoutPass.status).toBe("PASS");
    expect(stdoutPass.verification.some((v) => v.kind === "structured.stdoutClean" && v.ok)).toBe(true);
  });
});

describe("non-TTY agent hygiene checks", () => {
  it("passes stderrOnlyErrors, noColorClean, copyPasteSafe, and closedStdinFailFast when compliant", async () => {
    const script =
      'import fs from "node:fs";\n' +
      'if (process.argv[2] === "fix") { fs.writeFileSync("ok", "1"); process.exit(0); }\n' +
      'if (fs.existsSync("ok")) process.exit(0);\n' +
      'const msg = process.env.NO_COLOR === "1" ? "help: node tool.mjs fix\\n" : "\\u001b[31mhelp: node tool.mjs fix\\u001b[0m\\n";\n' +
      "process.stderr.write(msg);\n" +
      "process.exit(2);\n";
    const res = await runSingleCase(
      scriptCase("hygiene-all-pass", script, {
        recovery: { source: "output" },
        hygiene: {
          stderrOnlyErrors: true,
          noColorClean: true,
          copyPasteSafe: true,
          closedStdinFailFast: true,
          columns: 80
        }
      })
    );
    expect(res.status).toBe("PASS");
    for (const kind of [
      "hygiene.stderrOnlyErrors",
      "hygiene.noColorClean",
      "hygiene.copyPasteSafe",
      "hygiene.closedStdinFailFast"
    ]) {
      expect(res.verification.some((v) => v.kind === kind && v.ok), kind).toBe(true);
    }
  });

  it("flags NO_COLOR ANSI leaks, polluted stdout, and closed-stdin hangs", async () => {
    const leakyScript =
      'import fs from "node:fs";\n' +
      'if (process.argv[2] === "fix") { fs.writeFileSync("ok", "1"); process.exit(0); }\n' +
      'if (fs.existsSync("ok")) process.exit(0);\n' +
      'process.stdout.write("oops\\n");\n' +
      'process.stderr.write("\\u001b[31mhelp: node tool.mjs fix\\u001b[0m\\n");\n' +
      "process.exit(2);\n";
    const leakyRes = await runSingleCase(
      scriptCase("hygiene-leaks", leakyScript, {
        recovery: { source: "output" },
        hygiene: { stderrOnlyErrors: true, noColorClean: true }
      })
    );
    expect(leakyRes.status).toBe("VERIFY_FAILED");
    expect(leakyRes.verification.some((v) => v.kind === "hygiene.stderrOnlyErrors" && !v.ok)).toBe(true);
    expect(leakyRes.verification.some((v) => v.kind === "hygiene.noColorClean" && !v.ok)).toBe(true);

    // Fails closedStdinFailFast when the closed-stdin probe hangs until timeout.
    const eofHang =
      'import fs from "node:fs";\n' +
      'if (process.argv[2] === "fix") { fs.writeFileSync("ok", "1"); process.exit(0); }\n' +
      'if (fs.existsSync("ok")) process.exit(0);\n' +
      'const count = fs.existsSync("runs") ? Number(fs.readFileSync("runs", "utf8")) : 0;\n' +
      'fs.writeFileSync("runs", String(count + 1));\n' +
      'if (count >= 1) { setTimeout(() => process.exit(2), 10000); } else { process.stderr.write("help: node tool.mjs fix\\n"); process.exit(2); }\n';
    const eofRes = await runSingleCase(
      scriptCase("hygiene-eof-hang", eofHang, {
        timeout: "1s",
        recovery: { source: "output" },
        hygiene: { closedStdinFailFast: true }
      })
    );
    expect(eofRes.status).toBe("VERIFY_FAILED");
    expect(eofRes.verification.some((v) => v.kind === "hygiene.closedStdinFailFast" && !v.ok && v.message.includes("hung"))).toBe(true);
  });
});
