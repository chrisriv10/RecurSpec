import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveExecutable } from "../../src/runner/resolve-exe.js";

describe("resolveExecutable", () => {
  it("resolves the current node binary through PATH", () => {
    const dir = path.dirname(process.execPath);
    const base = path.basename(process.execPath).replace(/\.(exe|cmd|bat)$/i, "");
    const found = resolveExecutable(base, { PATH: dir });
    expect(found).not.toBeNull();
  });

  it("returns null for missing binaries", () => {
    expect(resolveExecutable("recurspec-definitely-not-a-real-binary", { PATH: "/usr/bin" })).toBeNull();
    expect(resolveExecutable("", { PATH: "/usr/bin" })).toBeNull();
    expect(resolveExecutable("   ", { PATH: "/usr/bin" })).toBeNull();
  });

  it("checks relative paths with separators directly", () => {
    expect(resolveExecutable("./does-not-exist-xyz", { PATH: "/usr/bin" })).toBeNull();
    expect(resolveExecutable(process.execPath, {})).toBe(process.execPath);
  });

  it("rejects directories and resolves relative executables against custom cwd", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "rs-resolve-exe-"));
    try {
      const subDir = path.join(dir, "tool-dir");
      await mkdir(subDir);
      expect(resolveExecutable("./tool-dir", {}, dir)).toBeNull();
      expect(resolveExecutable("tool-dir", { PATH: dir })).toBeNull();

      const fileName = process.platform === "win32" ? "mytool.cmd" : "mytool";
      const filePath = path.join(dir, fileName);
      await writeFile(filePath, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
      if (process.platform !== "win32") await chmod(filePath, 0o755);

      const rel = process.platform === "win32" ? "./mytool" : "./mytool";
      expect(resolveExecutable(rel, {}, dir)).toBe(path.resolve(dir, fileName));
      // Must not resolve against process.cwd() when custom cwd is omitted.
      expect(resolveExecutable(rel, {})).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
