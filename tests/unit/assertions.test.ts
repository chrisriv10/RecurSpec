import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { checkExitCode, checkStream } from "../../src/assertions/output.js";
import { checkFiles } from "../../src/assertions/files.js";
import { checkJsonAssertions } from "../../src/assertions/json.js";
import { applyWorkspaceSpec } from "../../src/runner/workspace.js";
import { resolveInWorkspaceReal } from "../../src/safety/paths.js";

describe("checkExitCode", () => {
  it("handles zero, nonzero, and exact codes", () => {
    expect(checkExitCode(1, "nonzero").ok).toBe(true);
    expect(checkExitCode(0, "nonzero").ok).toBe(false);
    expect(checkExitCode(0, "zero").ok).toBe(true);
    expect(checkExitCode(2, 2).ok).toBe(true);
    expect(checkExitCode(1, 2).ok).toBe(false);
    expect(checkExitCode(null, "nonzero").ok).toBe(false);
  });
});

describe("checkStream", () => {
  it("checks contains, notContains, and regex matches", () => {
    expect(checkStream("stderr", "hello world", { contains: "hello" }).ok).toBe(true);
    expect(checkStream("stderr", "hello world", { contains: "bye" }).ok).toBe(false);
    expect(checkStream("stderr", "hello world", { notContains: "bye" }).ok).toBe(true);
    expect(checkStream("stderr", "hello world", { notContains: "hello" }).ok).toBe(false);
    expect(checkStream("stderr", "code 42", { matches: "code \\d+" }).ok).toBe(true);
    expect(checkStream("stderr", "code x", { matches: "code \\d+" }).ok).toBe(false);
  });

  it("supports arrays and reports invalid regexes", () => {
    const res = checkStream("stderr", "a and b", { contains: ["a", "b"] });
    expect(res.ok).toBe(true);
    const bad = checkStream("stderr", "a", { matches: "([" });
    expect(bad.ok).toBe(false);
  });
});

describe("checkFiles", () => {
  const dir = os.tmpdir();

  it("reports missing and present files without throwing", async () => {
    const details = await checkFiles(dir, {
      exists: ["definitely-missing-" + process.pid],
      notExists: ["definitely-missing-" + process.pid]
    });
    expect(details).toEqual([
      { ok: false, kind: "files.exists", message: expect.stringContaining("Expected file to exist") },
      { ok: true, kind: "files.notExists", message: expect.stringContaining("correctly absent") }
    ]);
  });

  it("reports an out-of-workspace notExists path as a failed check, not a crash", async () => {
    const details = await checkFiles(dir, { notExists: ["../outside"] });
    expect(details).toHaveLength(1);
    expect(details[0]?.ok).toBe(false);
    expect(details[0]?.kind).toBe("files.notExists");
    expect(details[0]?.message).toContain("outside the workspace");
  });

  it("rejects symlinks/junctions pointing outside the workspace for file, json, and workspace ops", async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), "rs-sym-"));
    const ws = path.join(base, "ws");
    const outside = path.join(base, "outside");
    try {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(ws, { recursive: true });
      await mkdir(outside, { recursive: true });
      await writeFile(path.join(outside, "secret.txt"), "top-secret", "utf8");
      await writeFile(path.join(outside, "secret.json"), JSON.stringify({ key: "leak" }), "utf8");

      const linkType = process.platform === "win32" ? "junction" : "dir";
      await symlink(outside, path.join(ws, "escape"), linkType);

      await expect(resolveInWorkspaceReal(ws, "escape/secret.txt")).rejects.toThrow(/outside the workspace/);
      await expect(resolveInWorkspaceReal(ws, "escape/new/nested.txt")).rejects.toThrow(/outside the workspace/);

      const fileChecks = await checkFiles(ws, {
        exists: ["escape/secret.txt"],
        notExists: ["escape/secret.txt"]
      });
      expect(fileChecks).toHaveLength(2);
      expect(fileChecks.every((d) => !d.ok && d.message.includes("outside the workspace"))).toBe(true);

      const jsonChecks = await checkJsonAssertions(ws, {
        path: "escape/secret.json",
        assertions: { key: "leak" }
      });
      expect(jsonChecks).toHaveLength(1);
      expect(jsonChecks[0]?.ok).toBe(false);
      expect(jsonChecks[0]?.message).toContain("outside the workspace");

      await expect(
        applyWorkspaceSpec(ws, base, { write: { "escape/pwned.txt": "nope" } })
      ).rejects.toThrow(/outside the workspace/);

      await expect(
        applyWorkspaceSpec(ws, base, { root: "escape" })
      ).rejects.toThrow(/outside the workspace/);

      const proj = path.join(base, "proj");
      await mkdir(proj, { recursive: true });
      await symlink(outside, path.join(proj, "out-link"), linkType);
      await expect(
        applyWorkspaceSpec(ws, proj, { copy: ["out-link"] })
      ).rejects.toThrow(/outside the project directory/);
      await expect(
        applyWorkspaceSpec(ws, proj, { copy: ["out-link/secret.txt"] })
      ).rejects.toThrow(/outside the project directory/);

      // Also test dangling file symlinks where supported without elevated privileges.
      const danglingLink = path.join(ws, "dangling.txt");
      try {
        await symlink(path.join(outside, "missing.txt"), danglingLink, "file");
        await expect(resolveInWorkspaceReal(ws, "dangling.txt")).rejects.toThrow(/outside the workspace/);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "EPERM") throw err;
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
