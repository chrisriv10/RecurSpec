import { access, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acmeArgs, baseConfig, repoRoot, runSingleCase } from "../helpers/acme.js";
import { runCase } from "../../src/runner/runner.js";
import { runStep } from "../../src/runner/process.js";
import { buildRunResult } from "../../src/reporting/summary.js";
import { renderJson } from "../../src/reporting/json-reporter.js";
import { renderJUnit } from "../../src/reporting/junit.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe("workspace, timeouts, verification, and hooks", () => {
  it("times out hanging commands and reports TIMEOUT", async () => {
    const result = await runSingleCase({
      name: "timeout",
      timeout: "500ms",
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: process.execPath, args: acmeArgs("hang") },
      failure: { exitCode: "nonzero" },
      verify: { rerunOriginal: true, exitCode: 0 }
    });
    expect(result.status).toBe("TIMEOUT");
  });

  it("resolves a relative run.cwd inside the isolated workspace", async () => {
    const result = await runSingleCase({
      name: "relative-cwd",
      workspace: { write: { "sub/where.mjs": "console.log(process.cwd())\n" } },
      run: { command: process.execPath, args: ["where.mjs"], cwd: "sub" },
      failure: { exitCode: 0 },
      recovery: { source: "output" }
    });
    expect(result.status).toBe("NO_RECOVERY_ADVICE");
    const cwd = result.initialFailure?.cwd ?? "";
    expect(path.isAbsolute(cwd)).toBe(true);
    expect(path.basename(cwd)).toBe("sub");
  });

  it("refuses a relative run.cwd that escapes the isolated workspace", async () => {
    const result = await runSingleCase({
      name: "cwd-traversal",
      workspace: { write: { "where.mjs": "console.log(process.cwd())\n" } },
      run: { command: process.execPath, args: ["where.mjs"], cwd: "../.." }
    });
    expect(result.status).toBe("INTERNAL_ERROR");
    expect(result.error ?? "").toMatch(/outside the workspace/);
  });

  it("keeps absolute run.cwd behavior for cases and hooks", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "rs-absolute-"));
    try {
      await writeFile(path.join(outside, "where.mjs"), "console.log(process.cwd())\n", "utf8");
      const result = await runSingleCase({
        name: "absolute-cwd",
        run: { command: process.execPath, args: [path.join(outside, "where.mjs")], cwd: outside },
        failure: { exitCode: 0 }
      });
      expect(result.status).toBe("NO_RECOVERY_ADVICE");
      expect(result.initialFailure?.cwd).toBe(outside);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses a relative run.cwd that resolves through a symlink outside the workspace", async (ctx) => {
    const root = await mkdtemp(path.join(tmpdir(), "rs-symlink-root-"));
    const outside = await mkdtemp(path.join(tmpdir(), "rs-symlink-out-"));
    try {
      try {
        // Junctions work on Windows without elevation; on POSIX the type is ignored.
        await symlink(outside, path.join(root, "link"), "junction");
      } catch {
        ctx.skip();
        return;
      }
      await expect(
        runStep(
          { command: process.execPath, args: ["-e", "0"], cwd: "link" },
          { cwd: root, defaultTimeoutMs: 5000 }
        )
      ).rejects.toThrow(/outside the workspace/);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("resolves a legitimate dot-prefixed cwd inside the isolated workspace", async () => {
    const result = await runSingleCase({
      name: "dot-cache-cwd",
      workspace: { write: { "..cache/where.mjs": "console.log(process.cwd())\n" } },
      run: { command: process.execPath, args: ["where.mjs"], cwd: "..cache" },
      failure: { exitCode: 0 },
      recovery: { source: "output" }
    });
    expect(result.status).toBe("NO_RECOVERY_ADVICE");
    const cwd = result.initialFailure?.cwd ?? "";
    expect(path.isAbsolute(cwd)).toBe(true);
    expect(path.basename(cwd)).toBe("..cache");
  });

  it("refuses a run.cwd through a dot-prefixed symlink outside the workspace", async (ctx) => {
    const root = await mkdtemp(path.join(tmpdir(), "rs-dot-cache-root-"));
    const outside = await mkdtemp(path.join(tmpdir(), "rs-dot-cache-out-"));
    try {
      try {
        await symlink(outside, path.join(root, "..cache-link"), "junction");
      } catch {
        ctx.skip();
        return;
      }
      await expect(
        runStep(
          { command: process.execPath, args: ["-e", "0"], cwd: "..cache-link" },
          { cwd: root, defaultTimeoutMs: 5000 }
        )
      ).rejects.toThrow(/outside the workspace/);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("never modifies the source directory", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "rs-source-"));
    try {
      await writeFile(path.join(projectDir, "marker.txt"), "do not touch", "utf8");
      const kase = {
        name: "isolation",
        workspace: { copy: ["demo/acme-cli/**"] },
        run: { command: process.execPath, args: acmeArgs("deploy") },
        failure: { exitCode: "nonzero" as const },
        recovery: { source: "output" as const },
        verify: { rerunOriginal: true, exitCode: 0 as const }
      };
      const result = await runCase(baseConfig([kase]), kase, { configDir: repoRoot });
      expect(result.status).toBe("PASS");
      expect(await fileExists(path.join(projectDir, "marker.txt"))).toBe(true);
      expect(await fileExists(path.join(projectDir, ".acme", "initialized"))).toBe(false);
      expect(await fileExists(path.join(repoRoot, ".acme"))).toBe(false);
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  });

  it("rejects workspace paths that escape isolation", async () => {
    const result = await runSingleCase({
      name: "traversal",
      workspace: { copy: ["demo/acme-cli/**"], write: { "../../escape.txt": "nope" } },
      run: { command: process.execPath, args: acmeArgs("deploy") }
    });
    expect(result.status).toBe("INTERNAL_ERROR");
    expect(result.error ?? "").toMatch(/outside the isolated workspace/);
  });

  it("checks file and JSON postconditions", async () => {
    const result = await runSingleCase({
      name: "postconditions",
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: process.execPath, args: acmeArgs("deploy") },
      failure: { exitCode: "nonzero" as const },
      recovery: { source: "output" as const },
      verify: {
        rerunOriginal: true,
        exitCode: 0 as const,
        files: { exists: [".acme/config.json"], notExists: [".acme/error.lock"] },
        json: { path: ".acme/config.json", assertions: { initialized: true, project: "test" } }
      }
    });
    expect(result.status).toBe("PASS");
  });

  it("reports VERIFY_FAILED when postconditions fail after a good rerun", async () => {
    const result = await runSingleCase({
      name: "verify-failed",
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: process.execPath, args: acmeArgs("deploy") },
      failure: { exitCode: "nonzero" as const },
      recovery: { source: "output" as const },
      verify: {
        rerunOriginal: true,
        exitCode: 0 as const,
        json: { path: ".acme/config.json", assertions: { project: "wrong-value" } }
      }
    });
    expect(result.status).toBe("VERIFY_FAILED");
  });

  it("supports scripted stdin for explicit recovery steps", async () => {
    const result = await runSingleCase({
      name: "stdin",
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: process.execPath, args: acmeArgs("publish") },
      failure: { exitCode: "nonzero" as const },
      recovery: {
        steps: [
          { command: process.execPath, args: acmeArgs("login-prompt"), stdin: ["dev@example.com", "s3cret"] }
        ]
      },
      verify: { rerunOriginal: true, stdout: { contains: "Published successfully" } }
    });
    expect(result.status).toBe("PASS");
  });

  it("runs teardown even when verification fails and can preserve the workspace", async () => {
    const result = await runSingleCase({
      name: "teardown",
      workspace: { copy: ["demo/acme-cli/**"], preserve: true },
      run: { command: process.execPath, args: acmeArgs("deploy") },
      failure: { exitCode: "nonzero" as const },
      recovery: { source: "output" as const },
      teardown: [
        {
          command: process.execPath,
          args: ["-e", "require(\u0027fs\u0027).writeFileSync(\u0027torn-down.txt\u0027,\u0027yes\u0027)"]
        }
      ],
      verify: {
        rerunOriginal: true,
        exitCode: 0 as const,
        json: { path: ".acme/config.json", assertions: { project: "wrong-value" } }
      }
    });
    try {
      expect(result.status).toBe("VERIFY_FAILED");
      expect(result.workspace).toBeDefined();
      const content = await readFile(path.join(result.workspace as string, "torn-down.txt"), "utf8");
      expect(content).toBe("yes");
    } finally {
      if (result.workspace) await rm(result.workspace, { recursive: true, force: true });
    }
  });

  it("masks configured secrets in stored output", async () => {
    const result = await runSingleCase({
      name: "secrets",
      env: { ACME_SCENARIO: "structured" },
      secrets: ["ACME_SCENARIO"],
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: process.execPath, args: acmeArgs("deploy") },
      failure: { exitCode: "nonzero" as const },
      recovery: { source: "structured" as const, format: "json" as const },
      verify: { rerunOriginal: true, exitCode: 0 as const }
    });
    expect(result.status).toBe("PASS");
  });

  it("masks secrets across advice, decision, trace, and all reporters", async () => {
    const envSecret = "TOP_SECRET_ENV_VALUE_991";
    const mutatedSecret = "TOP_SECRET_MUTATED_VALUE_772";
    const result = await runSingleCase({
      name: "secret-redaction-all",
      env: { API_TOKEN: envSecret },
      mutate: { envSet: { MUTATED_TOKEN: mutatedSecret } },
      secrets: ["API_TOKEN", "MUTATED_TOKEN"],
      workspace: {
        write: {
          "leak.mjs": [
            "const a = process.env.API_TOKEN;",
            "const b = process.env.MUTATED_TOKEN;",
            "console.error('Run one of the following commands:');",
            "console.error('$ acme login --token ' + a);",
            "console.error('$ acme auth --token ' + b);",
            "process.exit(2);"
          ].join("\n")
        }
      },
      run: { command: process.execPath, args: ["leak.mjs"] },
      failure: { exitCode: 2 },
      recovery: { source: "output" }
    });
    expect(result.status).toBe("AMBIGUOUS_RECOVERY");
    expect(result.extractedAdvice.length).toBeGreaterThanOrEqual(2);
    expect(result.decision?.ambiguity_reason).toBeDefined();

    const runResult = buildRunResult([result], []);
    const json = renderJson(runResult);
    const junit = renderJUnit(runResult);
    const markdown = renderMarkdown(runResult);

    for (const rendered of [json, junit, markdown]) {
      expect(rendered).not.toContain(envSecret);
      expect(rendered).not.toContain(mutatedSecret);
    }
    expect(json).toContain("***");
    expect(result.extractedAdvice.some((a) => a.args.includes("***") || a.raw.includes("***"))).toBe(true);
    expect(result.decision?.candidates.some((c) => c.args.includes("***"))).toBe(true);
  });
});
