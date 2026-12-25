import { describe, expect, it } from "vitest";
import { validateConfigObject } from "../../src/config/schema.js";

describe("validateConfigObject", () => {
  it("accepts a minimal valid config", () => {
    const res = validateConfigObject({
      version: 1,
      cases: [{ name: "x", run: { command: "acme", args: ["deploy"] } }]
    });
    expect(res.ok).toBe(true);
  });

  it("reports bad maxHops with a path", () => {
    const res = validateConfigObject({
      version: 1,
      cases: [
        {
          name: "x",
          run: { command: "acme" },
          recovery: { maxHops: 20 }
        }
      ]
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => i.path.includes("maxHops"))).toBe(true);
    }
  });

  it("requires run.command and case names", () => {
    const res = validateConfigObject({ version: 1, cases: [{ name: "x" }] });
    expect(res.ok).toBe(false);
  });

  it("rejects configs without cases", () => {
    expect(validateConfigObject({ version: 1, cases: [] }).ok).toBe(false);
  });

  it("validates backend configuration and allows image override at resolution time", () => {
    expect(
      validateConfigObject({
        version: 1,
        backend: { runtime: "docker", image: "node:22-alpine", limits: { cpus: "1.5", memory: "512m", pids: 128 } },
        cases: [{ name: "x", run: { command: "acme" } }]
      }).ok
    ).toBe(true);
    expect(
      validateConfigObject({
        version: 1,
        backend: { runtime: "docker" },
        cases: [{ name: "x", run: { command: "acme" } }]
      }).ok
    ).toBe(true);
    expect(
      validateConfigObject({
        version: 1,
        backend: { runtime: "lxc" },
        cases: [{ name: "x", run: { command: "acme" } }]
      }).ok
    ).toBe(false);
    expect(
      validateConfigObject({
        version: 1,
        backend: { runtime: "docker", limits: { memory: "huge" } },
        cases: [{ name: "x", run: { command: "acme" } }]
      }).ok
    ).toBe(false);
    expect(
      validateConfigObject({
        version: 1,
        backend: { runtime: "docker", extra: true },
        cases: [{ name: "x", run: { command: "acme" } }]
      }).ok
    ).toBe(false);
  });
});
