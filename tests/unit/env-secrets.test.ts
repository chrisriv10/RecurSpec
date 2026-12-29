import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverCandidates } from "../../src/discovery/discover.js";
import { buildCaseEnv, buildHostEnv } from "../../src/runner/env.js";
import { collectSecretValues, redactSecrets } from "../../src/util/secrets.js";
import type { RecoveryCase, RecurSpecConfig } from "../../src/types/config.js";

const parent = {
  PATH: "/bin",
  HOME: "/home/test",
  GITHUB_TOKEN: "ghp_secret",
  OPENAI_API_KEY: "sk-secret",
  CUSTOM: "custom",
};

const config: RecurSpecConfig = { version: 1, cases: [] };

function kase(over: Partial<RecoveryCase> = {}): RecoveryCase {
  return { name: "case", run: { command: "tool" }, ...over };
}

describe("buildCaseEnv", () => {
  it("passes only PATH/HOME by default, not secrets", () => {
    const env = buildCaseEnv(config, kase(), parent);
    expect(env.PATH).toBe("/bin");
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.CUSTOM).toBeUndefined();
  });

  it("inherits only listed vars", () => {
    const env = buildCaseEnv(config, kase({ inheritEnv: ["CUSTOM"] }), parent);
    expect(env.CUSTOM).toBe("custom");
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it("case env overrides defaults", () => {
    const env = buildCaseEnv(
      { ...config, defaults: { env: { FOO: "default" } } },
      kase({ env: { FOO: "case" } }),
      parent,
    );
    expect(env.FOO).toBe("case");
  });
});

describe("secrets", () => {
  it("collects secret-looking env values", () => {
    const values = collectSecretValues({ API_KEY: "abc123", PATH: "/bin", PASSWORD: "hunter2" });
    expect(values).toContain("abc123");
    expect(values).toContain("hunter2");
    expect(values).not.toContain("/bin");
  });

  it("redacts secret values from text", () => {
    expect(redactSecrets("token is abc123 ok", ["abc123"])).toBe("token is [REDACTED] ok");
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
