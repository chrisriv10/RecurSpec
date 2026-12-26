import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import "../../src/integrations/vitest.js";
import {
  recurSpecMatchers as jestMatchers,
  registerRecurSpecMatchers as registerJestMatchers
} from "../../src/integrations/jest.js";
import { recurSpecMatchers } from "../../src/integrations/matchers.js";
import type { CaseResult } from "../../src/types/result.js";
import { repoRoot } from "../helpers/acme.js";

function makeCaseResult(overrides: Partial<CaseResult> & { name: string; status: CaseResult["status"] }): CaseResult {
  return {
    durationMs: 42,
    hops: 1,
    originalCommand: "tool deploy",
    initialFailure: null,
    failureMatched: true,
    extractedAdvice: [],
    selectedAdvice: null,
    recoverySteps: [],
    safetyEvaluations: [],
    verification: [],
    verifyOk: overrides.status === "PASS",
    completion: { mode: "retry", verified: overrides.status === "PASS" },
    trace: { nodes: [], edges: [], path: ["tool deploy"] },
    warnings: [],
    ...overrides
  };
}

async function withFixtureDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "rs-matchers-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeAcmeFixture(dir: string): Promise<string> {
  await mkdir(path.join(dir, "demo", "acme-cli"), { recursive: true });
  await cp(path.join(repoRoot, "demo", "acme-cli", "acme.mjs"), path.join(dir, "demo", "acme-cli", "acme.mjs"));
  const cfg = path.join(dir, "recurspec.config.mjs");
  await writeFile(
    cfg,
    `export default {
  version: 1,
  cases: [
    {
      name: "acme-pass",
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: "node", args: ["demo/acme-cli/acme.mjs", "deploy"] },
      failure: { exitCode: "nonzero" },
      recovery: { source: "output" },
      verify: { rerunOriginal: true, exitCode: 0 }
    }
  ]
};
`,
    "utf8"
  );
  return cfg;
}

describe("recurspec/vitest matchers", () => {
  it("passes toRecover on config path and RunOptions with maxHops and expectedCompletion", async () => {
    await withFixtureDir(async (dir) => {
      const cfg = await writeAcmeFixture(dir);
      await expect(cfg).toRecover({ cwd: dir, maxHops: 2, expectedCompletion: "retry" });
      await expect({ cwd: dir, configPath: cfg }).toRecover({ case: "acme-pass" });
    });
  });

  it("supports .not.toRecover and rejects invalid maxHops with rich failure details", async () => {
    const failed = makeCaseResult({
      name: "ambiguous-case",
      status: "AMBIGUOUS_RECOVERY",
      decision: {
        kind: "ambiguous",
        ambiguity_reason: "two mutually exclusive commands tied at confidence 0.90",
        candidates: []
      },
      failureDetail: "refused to guess between candidates"
    });
    await expect(failed).not.toRecover();

    const res = await recurSpecMatchers.toRecover(failed);
    expect(res.pass).toBe(false);
    const msg = res.message();
    expect(msg).toContain("ambiguous-case");
    expect(msg).toContain("expected: PASS, received: AMBIGUOUS_RECOVERY");
    expect(msg).toContain("ambiguity_reason: two mutually exclusive commands tied at confidence 0.90");
    expect(msg).toContain("failureDetail: refused to guess between candidates");
    expect(msg).toContain("chain: tool deploy");

    const passed = makeCaseResult({
      name: "slow-pass",
      status: "PASS",
      hops: 2,
      recoverySteps: [
        { command: "tool", args: ["step1"], exitCode: 0, stdout: "", stderr: "", durationMs: 5, timedOut: false, cwd: "." },
        { command: "tool", args: ["step2"], exitCode: 0, stdout: "", stderr: "", durationMs: 5, timedOut: false, cwd: "." }
      ]
    });
    const hopRes = await recurSpecMatchers.toRecover(passed, { maxHops: 1 });
    expect(hopRes.pass).toBe(false);
    expect(hopRes.message()).toContain("expected hops <= 1, received: 2");
    expect(hopRes.message()).toContain("tool deploy -> tool step1 -> tool step2 -> tool deploy");
  });

  it("supports toBlockRecovery with reason substring or regex matching", async () => {
    const blocked = makeCaseResult({
      name: "blocked-sudo",
      status: "BLOCKED_RECOVERY",
      blockedReason: "Blocked dangerous command: sudo"
    });
    await expect(blocked).toBlockRecovery();
    await expect(blocked).toBlockRecovery({ reason: "dangerous command" });
    await expect(blocked).toBlockRecovery({ reason: /sudo/i });

    const wrongReason = await recurSpecMatchers.toBlockRecovery(blocked, { reason: "network" });
    expect(wrongReason.pass).toBe(false);
    expect(wrongReason.message()).toContain("blockedReason: Blocked dangerous command: sudo");
  });

  it("supports toHaveRecoveryStatus for specific CaseStatus outcomes", async () => {
    const unbound = makeCaseResult({
      name: "unbound-case",
      status: "UNBOUND_PLACEHOLDER",
      unboundPlaceholders: ["<branch>"],
      failureDetail: "Unbound placeholder(s): <branch>"
    });
    await expect(unbound).toHaveRecoveryStatus("UNBOUND_PLACEHOLDER");

    const userAction = makeCaseResult({
      name: "manual-step",
      status: "USER_ACTION_REQUIRED",
      failureDetail: "Run interactive login"
    });
    await expect(userAction).toHaveRecoveryStatus("USER_ACTION_REQUIRED");

    const mismatch = await recurSpecMatchers.toHaveRecoveryStatus(unbound, "RECOVERY_LOOP");
    expect(mismatch.pass).toBe(false);
    expect(mismatch.message()).toContain("expected: RECOVERY_LOOP, received: UNBOUND_PLACEHOLDER");
    expect(mismatch.message()).toContain("unboundPlaceholders: <branch>");
  });

  it("redacts secrets in matcher failure messages and thrown config errors", async () => {
    const secretValue = "super-secret-token-xyz-9876";
    const leaky = makeCaseResult({
      name: "secret-case",
      status: "RECOVERY_COMMAND_FAILED",
      failureDetail: `auth failed with ${secretValue}`,
      decision: {
        kind: "ambiguous",
        ambiguity_reason: `hint referenced ${secretValue}`,
        candidates: []
      }
    });
    const res = await recurSpecMatchers.toRecover(leaky, {
      secrets: ["TEST_MATCHER_SECRET"],
      env: { TEST_MATCHER_SECRET: secretValue }
    });
    expect(res.pass).toBe(false);
    expect(res.message()).not.toContain(secretValue);
    expect(res.message()).toContain("***");

    await withFixtureDir(async (dir) => {
      const cfg = path.join(dir, "recurspec.config.mjs");
      await writeFile(
        cfg,
        `export default {
  version: 1,
  cases: [
    {
      name: "real-secret-fail",
      secrets: ["API_TOKEN"],
      env: { API_TOKEN: ${JSON.stringify(secretValue)} },
      run: { command: "node", args: ["-e", "console.error('Hint: run tool --token ' + process.env.API_TOKEN); process.exit(1)"] },
      failure: { exitCode: "nonzero" },
      recovery: { source: "output" },
      verify: { rerunOriginal: true, exitCode: 0 }
    }
  ]
};
`,
        "utf8"
      );
      const realRes = await recurSpecMatchers.toRecover(cfg, { cwd: dir });
      expect(realRes.pass).toBe(false);
      expect(realRes.message()).not.toContain(secretValue);
    });

    await expect(
      recurSpecMatchers.toRecover(`/nonexistent/${secretValue}.yml`, {
        secrets: ["ERR_SECRET"],
        env: { ERR_SECRET: secretValue }
      })
    ).rejects.toSatisfy((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return !msg.includes(secretValue) && msg.includes("***");
    });
  });

  it("rejects on missing config so .not.toRecover never falsely passes", async () => {
    await expect(recurSpecMatchers.toRecover("/definitely/missing/recurspec.yml")).rejects.toThrow(/could not find/i);
  });
});

describe("recurspec/jest adapter", () => {
  it("registers shared matchers via a mocked expect.extend and validates missing expect", async () => {
    let captured: Record<string, unknown> | undefined;
    registerJestMatchers({
      extend(matchers) {
        captured = matchers as Record<string, unknown>;
      }
    });
    expect(captured).toBe(jestMatchers);
    expect(captured?.toRecover).toBe(recurSpecMatchers.toRecover);
    expect(captured?.toBlockRecovery).toBe(recurSpecMatchers.toBlockRecovery);
    expect(captured?.toHaveRecoveryStatus).toBe(recurSpecMatchers.toHaveRecoveryStatus);

    const passed = await jestMatchers.toHaveRecoveryStatus(
      makeCaseResult({ name: "ok", status: "PASS" }),
      "PASS"
    );
    expect(passed.pass).toBe(true);

    const prev = (globalThis as { expect?: unknown }).expect;
    (globalThis as { expect?: unknown }).expect = undefined;
    try {
      expect(() => registerJestMatchers()).toThrow(/expect\.extend/i);
    } finally {
      (globalThis as { expect?: unknown }).expect = prev;
    }
  });
});
