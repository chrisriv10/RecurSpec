import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverCandidates } from "../../src/discovery/discover.js";
import { buildCaseEnv, buildHostEnv } from "../../src/runner/env.js";
import { formatEnvForDisplay, maskSecrets } from "../../src/util/secrets.js";
import type { RecurSpecConfig, RecoveryCase } from "../../src/types/config.js";

function config(): RecurSpecConfig {
  return { version: 1, cases: [] };
}

function kase(overrides: Partial<RecoveryCase> = {}): RecoveryCase {
  return { name: "x", run: { command: "node" }, ...overrides };
}

describe("buildCaseEnv", () => {
  it("always passes PATH through so executables resolve", () => {
    const env = buildCaseEnv(config(), kase(), { PATH: "/usr/bin", SECRET_X: "1" });
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["SECRET_X"]).toBeUndefined();
  });

  it("inherits only explicitly listed variables", () => {
    const env = buildCaseEnv(config(), kase({ inheritEnv: ["RS_TEST_VAR"] }), {
      PATH: "/usr/bin",
      RS_TEST_VAR: "yes",
      OTHER: "no",
    });
    expect(env["RS_TEST_VAR"]).toBe("yes");
    expect(env["OTHER"]).toBeUndefined();
  });

  it("lets case env win over defaults and inherited values", () => {
    const cfg = config();
    cfg.defaults = { env: { A: "default", B: "default" } };
    const env = buildCaseEnv(cfg, kase({ inheritEnv: ["A"], env: { A: "case" } }), { PATH: "p", A: "parent" });
    expect(env["A"]).toBe("case");
    expect(env["B"]).toBe("default");
  });
});

describe("maskSecrets", () => {
  it("masks values whose names look secret", () => {
    expect(maskSecrets({ GITHUB_TOKEN: "abc123", PATH: "/usr/bin", API_KEY: "k" })).toEqual({
      GITHUB_TOKEN: "***",
      PATH: "/usr/bin",
      API_KEY: "***",
    });
  });

  it("masks only values, never keys, and handles empty values", () => {
    expect(maskSecrets({ TOKEN: "" })).toEqual({ TOKEN: "" });
  });

  it("formats env for display with masking applied", () => {
    expect(formatEnvForDisplay({ B: "2", A_TOKEN: "secret" })).toBe("A_TOKEN=*** B=2");
  });
});

describe("buildHostEnv", () => {
  it("passes PATH and drops secrets from the parent environment", () => {
    const env = buildHostEnv({
      PATH: "/usr/bin",
      RECURSPEC_DISCOVER_SECRET: "dummy",
      GITHUB_TOKEN: "dummy-token",
    });
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["RECURSPEC_DISCOVER_SECRET"]).toBeUndefined();
    expect(env["GITHUB_TOKEN"]).toBeUndefined();
  });
});

describe("discoverCandidates environment", () => {
  it("does not expose parent secrets to the probed tool", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "recurspec-discover-env-"));
    const secret = "dummy-discover-secret";
    const previous = process.env.RECURSPEC_DISCOVER_SECRET;
    try {
      const stub = path.join(dir, "stub.mjs");
      await writeFile(
        stub,
        [
          'console.error(`secret=${process.env.RECURSPEC_DISCOVER_SECRET ?? "absent"}`);',
          'console.error("Run `node stub.mjs init` to continue.");',
          "process.exit(1);",
          "",
        ].join("\n"),
        "utf8",
      );
      process.env.RECURSPEC_DISCOVER_SECRET = secret;
      const candidates = await discoverCandidates({ command: process.execPath, args: [stub] });
      expect(candidates.length).toBeGreaterThan(0);
      for (const candidate of candidates) {
        expect(candidate.stderr).toContain("secret=absent");
        expect(candidate.stderr).not.toContain(secret);
      }
    } finally {
      if (previous === undefined) delete process.env.RECURSPEC_DISCOVER_SECRET;
      else process.env.RECURSPEC_DISCOVER_SECRET = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
