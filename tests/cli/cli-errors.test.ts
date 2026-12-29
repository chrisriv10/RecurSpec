import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { validateConfigObject } from "../../src/config/schema.js";
import { repoRoot } from "../helpers/acme.js";

const execFileAsync = promisify(execFile);
const cliJs = path.join(repoRoot, "dist", "cli.js");

// Note: dist is built once in tests/global-setup.ts before workers start.
// Test files must never rebuild/overwrite dist themselves: concurrent tsc
// writes while other workers spawn `node dist/cli.js` race on Windows file
// locking and produce flaky empty-stdout spawn failures.

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(cwd: string, args: string[], retries = 1): Promise<CliRun> {
  try {
    const res = await execFileAsync(process.execPath, [cliJs, ...args], { cwd, timeout: 120000 });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; errno?: number | string; syscall?: string; message?: string };
    // A codeless spawn failure (e.g. transient EMFILE/EBUSY under parallel
    // load) is environmental, not a product result: retry once, then fail
    // loudly. Never synthesize {code: 1, stdout: "", stderr: ""} because that
    // masquerades as a product failure and trips INTERNAL_ERROR assertions.
    if (typeof e.code !== "number") {
      if (retries > 0) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return runCli(cwd, args, retries - 1);
      }
      throw new Error(
        "runCli harness spawn failed for " + JSON.stringify(args) +
        " code=" + String(e.code) +
        " errno=" + String(e.errno ?? "?") +
        " syscall=" + String(e.syscall ?? "?") +
        " message=" + String(e.message ?? "?") +
        " stdout=" + JSON.stringify(e.stdout ?? "") +
        " stderr=" + JSON.stringify(String(e.stderr ?? "").slice(0, 2000))
      );
    }
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

async function makeProject(configYaml: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "rs-cli-err-"));
  await mkdir(path.join(dir, "demo", "acme-cli"), { recursive: true });
  await cp(path.join(repoRoot, "demo", "acme-cli", "acme.mjs"), path.join(dir, "demo", "acme-cli", "acme.mjs"));
  await writeFile(path.join(dir, "recurspec.yml"), configYaml, "utf8");
  return dir;
}

const PASSING_CONFIG = [
  "version: 1",
  "cases:",
  "  - name: cli-pass",
  "    tags: [smoke]",
  "    workspace:",
  "      copy: [demo/acme-cli/**]",
  "    run:",
  "      command: node",
  "      args: [demo/acme-cli/acme.mjs, deploy]",
  "    failure:",
  "      exitCode: nonzero",
  "    recovery:",
  "      source: output",
  "    verify:",
  "      rerunOriginal: true",
  "      exitCode: 0",
  ""
].join("\n");

function hasStackTrace(text: string): boolean {
  return /at .*\(.*:\d+:\d+\)/.test(text);
}

describe("recurspec CLI error paths", () => {
  it("rejects invalid YAML without a stack trace", async () => {
    const project = await makeProject("version: 1\ncases: [unclosed\n");
    try {
      const res = await runCli(project, ["validate"]);
      expect(res.code).toBe(2);
      expect(res.stderr).toMatch(/could not parse/i);
      expect(hasStackTrace(res.stderr)).toBe(false);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("reports schema errors with the offending path", async () => {
    const bad = PASSING_CONFIG.replace("      source: output", "      source: output\n      maxHops: 20");
    const project = await makeProject(bad);
    try {
      const res = await runCli(project, ["validate"]);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("maxHops");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("exits 2 with available cases when filters match nothing", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const byTag = await runCli(project, ["test", "--tag", "no-such-tag"]);
      expect(byTag.code).toBe(2);
      expect(byTag.stderr).toContain("No cases matched");
      expect(byTag.stderr).toContain("cli-pass");
      const byCase = await runCli(project, ["test", "--case", "no-such-case"]);
      expect(byCase.code).toBe(2);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("rejects unknown formats", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["test", "--format", "xml"]);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("Unknown format");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("survives invalid regexes as mismatches, not crashes", async () => {
    const bad = PASSING_CONFIG.replace("      exitCode: nonzero", "      exitCode: nonzero\n      stderr:\n        matches: \"([\"");
    const project = await makeProject(bad);
    try {
      const res = await runCli(project, ["test", "--format", "json"]);
      expect(res.code).toBe(1);
      const parsed = JSON.parse(res.stdout) as { cases: Array<{ status: string }> };
      expect(parsed.cases[0]?.status).toBe("FAILURE_MISMATCH");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("reports missing executables without a stack trace", async () => {
    const bad = PASSING_CONFIG.replace("      command: node", "      command: recurspec-definitely-not-a-real-binary");
    const project = await makeProject(bad);
    try {
      const res = await runCli(project, ["test"]);
      expect(res.code).toBe(1);
      expect(res.stdout, "code=" + String(res.code) + " stderr=" + res.stderr.slice(0, 2000)).toContain("INTERNAL_ERROR");
      expect(hasStackTrace(res.stdout + res.stderr)).toBe(false);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("emits a JSON error envelope for config errors in json mode", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rs-cli-empty-"));
    try {
      const res = await runCli(dir, ["test", "--format", "json"]);
      expect(res.code).toBe(2);
      const parsed = JSON.parse(res.stdout) as { error: string };
      expect(parsed.error).toContain("recurspec init");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("prints the recovery trace with --verbose on failures", async () => {
    const bad = PASSING_CONFIG.replace("      exitCode: 0\n", "      exitCode: 0\n      stdout:\n        contains: this-never-appears\n");
    const project = await makeProject(bad);
    try {
      const res = await runCli(project, ["test", "--verbose"]);
      expect(res.code).toBe(1);
      expect(res.stdout).toContain("Recovery path:");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("discover explains itself when no discover block exists", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["discover"]);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("discover:");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

describe("recurspec --dry-run", () => {
  it("prints the plan without executing anything", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["test", "--dry-run"]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("1. Create isolated workspace");
      expect(res.stdout).toContain("2. Run: node demo/acme-cli/acme.mjs deploy");
      expect(res.stdout).toContain("7. Retry original command");
      expect(res.stdout).toContain("Dry run: nothing was executed.");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("never resolves or runs the target command", async () => {
    const bad = PASSING_CONFIG.replace("      command: node", "      command: recurspec-definitely-not-a-real-binary");
    const project = await makeProject(bad);
    try {
      const res = await runCli(project, ["test", "--dry-run"]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("recurspec-definitely-not-a-real-binary");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("emits a versioned JSON plan", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["test", "--dry-run", "--format", "json"]);
      expect(res.code).toBe(0);
      const parsed = JSON.parse(res.stdout) as { version: number; plans: Array<{ name: string; completion: { mode: string } }> };
      expect(parsed.version).toBe(1);
      expect(parsed.plans[0]?.name).toBe("cli-pass");
      expect(parsed.plans[0]?.completion.mode).toBe("retry");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("rejects junit for dry runs", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["test", "--dry-run", "--format", "junit"]);
      expect(res.code).toBe(2);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
});

describe("recurspec discover", () => {
  async function makeDiscoverProject(): Promise<string> {
    const stub = [
      "console.error(\"Project not initialized. Run `node fix.mjs` to create it.\");",
      "process.exit(2);",
      ""
    ].join("\n");
    const config = [
      "version: 1",
      "discover:",
      "  command: " + JSON.stringify(process.execPath),
      "  args: [stub.mjs]",
      "cases:",
      "  - name: placeholder",
      "    run:",
      "      command: " + JSON.stringify(process.execPath),
      "      args: [stub.mjs]",
      ""
    ].join("\n");
    const project = await makeProject(config);
    await writeFile(path.join(project, "stub.mjs"), stub, "utf8");
    return project;
  }

  it("finds candidates offline and prints them cleanly without writing draft YAML", async () => {
    const project = await makeDiscoverProject();
    try {
      const res = await runCli(project, ["discover"]);
      expect(res.code).toBe(0);
      expect(res.stdout).toMatch(/\d+ candidate recovery contracts discovered:/);
      expect(res.stdout).toContain("mutation: empty-workspace");
      expect(res.stdout).toContain("advice: node fix.mjs");
      expect(res.stdout).toContain("recurspec discover --write");
      expect(existsSync(path.join(project, "recurspec.discovered.yml"))).toBe(false);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("writes valid draft YAML with --write that passes schema and CLI validation", async () => {
    const project = await makeDiscoverProject();
    try {
      const res = await runCli(project, ["discover", "--write"]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("Wrote draft cases to");

      const outPath = path.join(project, "recurspec.discovered.yml");
      expect(existsSync(outPath)).toBe(true);
      const raw = await readFile(outPath, "utf8");
      const parsed = parseYaml(raw) as unknown;
      const schemaCheck = validateConfigObject(parsed);
      expect(schemaCheck.ok).toBe(true);
      if (schemaCheck.ok) {
        expect(schemaCheck.config.cases.length).toBeGreaterThanOrEqual(1);
        expect(schemaCheck.config.cases.some((c) => c.name === "discovered-empty-workspace")).toBe(true);
      }

      const validateRes = await runCli(project, ["validate", "recurspec.discovered.yml"]);
      expect(validateRes.code).toBe(0);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe("recurspec backend CLI flags", () => {
  it("exits 2 when container backend lacks an image on run or dry-run", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const runRes = await runCli(project, ["test", "--backend", "docker"]);
      expect(runRes.code).toBe(2);
      expect(runRes.stderr).toContain("--image");
      expect(hasStackTrace(runRes.stderr)).toBe(false);

      const dryRes = await runCli(project, ["test", "--dry-run", "--backend", "podman"]);
      expect(dryRes.code).toBe(2);
      expect(dryRes.stderr).toContain("--image");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("rejects invalid --backend and --pids values with exit code 2", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      expect((await runCli(project, ["test", "--backend", "lxc"])).code).toBe(2);
      expect((await runCli(project, ["test", "--pids", "abc"])).code).toBe(2);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("applies container backend overrides in --dry-run JSON without spawning a runtime", async () => {
    const project = await makeProject(PASSING_CONFIG.replace("    run:", "    safety:\n      network: deny\n    run:"));
    try {
      const res = await runCli(project, [
        "test",
        "--dry-run",
        "--format",
        "json",
        "--backend",
        "docker",
        "--image",
        "node:22-alpine",
        "--cpus",
        "1",
        "--memory",
        "256m",
        "--pids",
        "64"
      ]);
      expect(res.code).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        plans: Array<{ backend: { runtime: string; image?: string; limits?: Record<string, unknown>; networkEnforcement: string } }>;
      };
      expect(parsed.plans[0]?.backend).toEqual({
        runtime: "docker",
        image: "node:22-alpine",
        limits: { cpus: "1", memory: "256m", pids: 64 },
        networkEnforcement: "enforced"
      });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("shows backend and network enforcement in explain output", async () => {
    const project = await makeProject(
      "backend:\n  runtime: docker\n  image: node:22-alpine\nsafety:\n  network: deny\n" + PASSING_CONFIG
    );
    try {
      const res = await runCli(project, ["explain", "cli-pass"]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("backend: docker (image: node:22-alpine)");
      expect(res.stdout).toContain("network: deny (enforced via --network=none)");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});

describe("recurspec CI triage flags and YAML line mapping", () => {
  it("records 1-indexed YAML case source locations and renders explain --graph as Mermaid", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["test", "--format", "json"]);
      expect(res.code).toBe(0);
      const parsed = JSON.parse(res.stdout) as { cases: Array<{ source?: { file: string; line: number } }> };
      expect(parsed.cases[0]?.source).toEqual({ file: "recurspec.yml", line: 3 });

      const graphRes = await runCli(project, ["explain", "cli-pass", "--graph"]);
      expect(graphRes.code).toBe(0);
      expect(graphRes.stdout).toContain("flowchart LR");
      expect(graphRes.stdout).toContain("Retry original command");
      expect(graphRes.stdout).toContain("PASS");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("rejects empty and non-finite --seed values with exit code 2", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      for (const seed of ["abc", "", "   ", "NaN", "Infinity", "-Infinity"]) {
        const res = await runCli(project, ["test", "--seed", seed]);
        expect(res.code, JSON.stringify(seed)).toBe(2);
        expect(res.stderr).toContain("--seed");
      }
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("emits a JSON error envelope for invalid --seed on run and dry-run", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      for (const flags of [[], ["--dry-run"]]) {
        const res = await runCli(project, ["test", ...flags, "--format", "json", "--seed", "abc"]);
        expect(res.code).toBe(2);
        expect(JSON.parse(res.stdout)).toEqual({ version: 1, error: expect.stringContaining("--seed") });
      }
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("records a numeric --seed in the run summary", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const res = await runCli(project, ["test", "--seed", "42", "--format", "json"]);
      expect(res.code).toBe(0);
      const parsed = JSON.parse(res.stdout) as { summary: { seed: number } };
      expect(parsed.summary.seed).toBe(42);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("validates --fail-on-regression and --min-recovery-rate cleanly with exit code 2", async () => {
    const project = await makeProject(PASSING_CONFIG);
    try {
      const noBase = await runCli(project, ["test", "--fail-on-regression"]);
      expect(noBase.code).toBe(2);
      expect(noBase.stderr).toContain("--baseline");

      const badRate = await runCli(project, ["test", "--min-recovery-rate", "150"]);
      expect(badRate.code).toBe(2);
      expect(badRate.stderr).toContain("--min-recovery-rate");
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("supports --baseline, --fail-on-regression, --min-recovery-rate, and knownBroken end-to-end", async () => {
    const failingCfg = PASSING_CONFIG.replace(
      "      exitCode: 0\n",
      "      exitCode: 0\n      stdout:\n        contains: never-matches\n"
    );
    const project = await makeProject(failingCfg);
    try {
      const basePath = path.join(project, "baseline.json");
      const first = await runCli(project, ["test", "--format", "json"]);
      expect(first.code).toBe(1);
      await writeFile(basePath, first.stdout, "utf8");

      const unchanged = await runCli(project, ["test", "--baseline", "baseline.json", "--fail-on-regression"]);
      expect(unchanged.code).toBe(0);
      expect(unchanged.stdout).toContain("0 regression(s), 0 resolved, 1 unchanged failure(s)");

      const lowRate = await runCli(project, ["test", "--baseline", "baseline.json", "--fail-on-regression", "--min-recovery-rate", "50"]);
      expect(lowRate.code).toBe(1);
      expect(lowRate.stderr).toContain("below --min-recovery-rate 50%");

      await writeFile(
        path.join(project, "recurspec.yml"),
        failingCfg.replace("  - name: cli-pass", "  - name: cli-pass\n    knownBroken: true\n    knownBrokenReason: issue-42"),
        "utf8"
      );
      const kbRes = await runCli(project, ["test", "--format", "json"]);
      expect(kbRes.code).toBe(0);
      const kbParsed = JSON.parse(kbRes.stdout) as {
        summary: { knownBrokenFailed: number; failed: number };
        cases: Array<{ status: string; knownBroken?: boolean; knownBrokenReason?: string }>;
      };
      expect(kbParsed.cases[0]?.status).toBe("PARTIAL_RECOVERY");
      expect(kbParsed.cases[0]?.knownBroken).toBe(true);
      expect(kbParsed.cases[0]?.knownBrokenReason).toBe("issue-42");
      expect(kbParsed.summary.knownBrokenFailed).toBe(1);
      expect(kbParsed.summary.failed).toBe(1);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
