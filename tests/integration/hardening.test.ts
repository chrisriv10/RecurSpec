import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runStep } from "../../src/runner/process.js";
import { baseConfig, repoRoot, runSingleCase } from "../helpers/acme.js";
import { runCase } from "../../src/runner/runner.js";
import type { RecoveryCase } from "../../src/types/config.js";

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe("process hardening", () => {
  it("captures large output without deadlock or truncation", async () => {
    const res = await runStep(
      { command: process.execPath, args: ["-e", "process.stdout.write('x'.repeat(5 * 1024 * 1024))"] },
      { cwd: repoRoot, env: { PATH: process.env["PATH"] ?? "" }, defaultTimeoutMs: 30000 }
    );
    expect(res.exitCode).toBe(0);
    expect(res.stdout.length).toBe(5 * 1024 * 1024);
  });

  it("runs teardown after a timeout and cleans the workspace by default", async () => {
    const result = await runSingleCase({
      name: "timeout-cleanup",
      timeout: "500ms",
      workspace: { copy: ["demo/acme-cli/**"] },
      run: { command: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"] },
      failure: { exitCode: "nonzero" },
      teardown: [
        {
          command: process.execPath,
          args: ["-e", "require(\u0027fs\u0027).writeFileSync(\u0027torn.txt\u0027,\u0027down\u0027)"]
        }
      ],
      verify: { rerunOriginal: true, exitCode: 0 }
    });
    expect(result.status).toBe("TIMEOUT");
    expect(result.workspace).toBeUndefined();
  });

  it("preserves the workspace on timeout when asked, with teardown applied", async () => {
    const result = await runSingleCase({
      name: "timeout-preserve",
      timeout: "500ms",
      workspace: { copy: ["demo/acme-cli/**"], preserveOnFailure: true },
      run: { command: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"] },
      failure: { exitCode: "nonzero" },
      teardown: [
        {
          command: process.execPath,
          args: ["-e", "require(\u0027fs\u0027).writeFileSync(\u0027torn.txt\u0027,\u0027down\u0027)"]
        }
      ],
      verify: { rerunOriginal: true, exitCode: 0 }
    });
    try {
      expect(result.status).toBe("TIMEOUT");
      expect(result.workspace).toBeDefined();
      expect(await exists(path.join(result.workspace as string, "torn.txt"))).toBe(true);
    } finally {
      if (result.workspace) {
        const { rm } = await import("node:fs/promises");
        await rm(result.workspace, { recursive: true, force: true });
      }
    }
  });

  it("reports a missing executable as INTERNAL_ERROR without a stack trace", async () => {
    const kase: RecoveryCase = {
      name: "missing-exe",
      run: { command: "recurspec-definitely-not-a-real-binary", args: [] }
    };
    const result = await runCase(baseConfig([kase]), kase, { configDir: repoRoot });
    expect(result.status).toBe("INTERNAL_ERROR");
    expect(result.error ?? "").toMatch(/Could not execute/);
    expect(result.error ?? "").not.toMatch(/at .*\(.*:\d+:\d+\)/);
  });
});

describe("cross-platform paths", () => {
  it("executes advice pointing at paths with spaces", async () => {
    const result = await runSingleCase({
      name: "spaces",
      workspace: {
        write: {
          "my dir/fix.mjs": "import { writeFileSync } from \"node:fs\";\nwriteFileSync(\".fixed3\", \"1\\n\");\n",
          "main.mjs":
            "import { existsSync } from \"node:fs\";\nif (!existsSync(\".fixed3\")) { console.error(\"Not ready. Run `node \\\"my dir/fix.mjs\\\"`.\"); process.exit(2); }\nconsole.log(\"ready\");\n"
        }
      },
      run: { command: process.execPath, args: ["main.mjs"] },
      failure: { exitCode: 2, stderr: { contains: "Not ready" } },
      recovery: { source: "output" },
      verify: { rerunOriginal: true, exitCode: 0 }
    });
    expect(result.status).toBe("PASS");
  });

  it("sees explicitly inherited variables in the child", async () => {
    process.env["RS_HARDENING_PROBE"] = "visible";
    try {
      const result = await runSingleCase({
        name: "inherit",
        inheritEnv: ["RS_HARDENING_PROBE"],
        run: {
          command: process.execPath,
          args: ["-e", "if (process.env.RS_HARDENING_PROBE !== \"visible\") { process.exit(3); }"]
        },
        failure: { exitCode: 0 },
        recovery: { steps: [] },
        verify: { rerunOriginal: false }
      });
      expect(result.failureMatched).toBe(true);
    } finally {
      delete process.env["RS_HARDENING_PROBE"];
    }
  });

  it("blocks uninherited parent process.env secrets via extendEnv: false", async () => {
    process.env["RECURSPEC_PARENT_SECRET"] = "super-secret-value";
    try {
      const blocked = await runSingleCase({
        name: "no-parent-secret-leak",
        run: {
          command: process.execPath,
          args: ["-e", "process.stdout.write(String(process.env.RECURSPEC_PARENT_SECRET ?? 'MISSING'))"]
        },
        failure: { exitCode: 0, stdout: { contains: "MISSING" } },
        recovery: { steps: [] },
        verify: { rerunOriginal: false }
      });
      expect(blocked.failureMatched).toBe(true);
      expect(blocked.initialFailure?.stdout).toBe("MISSING");

      const allowed = await runSingleCase({
        name: "explicit-parent-secret-allowed",
        inheritEnv: ["RECURSPEC_PARENT_SECRET"],
        run: {
          command: process.execPath,
          args: ["-e", "process.stdout.write(String(process.env.RECURSPEC_PARENT_SECRET ?? 'MISSING'))"]
        },
        failure: { exitCode: 0, stdout: { contains: "super-secret-value" } },
        recovery: { steps: [] },
        verify: { rerunOriginal: false }
      });
      expect(allowed.failureMatched).toBe(true);
    } finally {
      delete process.env["RECURSPEC_PARENT_SECRET"];
    }
  });

  it("terminates descendant processes on timeout", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "rs-tree-kill-"));
    const pidFile = path.join(dir, "child.pid");
    let childPid: number | undefined;
    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    try {
      const script = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });",
        "fs.writeFileSync(process.argv[1], String(child.pid));",
        "setTimeout(() => {}, 30000);"
      ].join(" ");
      const res = await runStep(
        { command: process.execPath, args: ["-e", script, pidFile] },
        { cwd: dir, env: { PATH: process.env["PATH"] ?? "" }, defaultTimeoutMs: 500 }
      );
      expect(res.timedOut).toBe(true);
      childPid = Number((await readFile(pidFile, "utf8")).trim());
      expect(Number.isInteger(childPid) && childPid > 0).toBe(true);

      // Give the OS a short moment to reap the killed descendant.
      let alive = true;
      for (let i = 0; i < 20; i += 1) {
        alive = isAlive(childPid);
        if (!alive) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(alive).toBe(false);
    } finally {
      if (childPid && isAlive(childPid)) {
        try {
          process.kill(childPid, "SIGKILL");
        } catch {
          // ignore
        }
      }
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses escaping workspace.root symlinks and out-link/secret.txt copies in runCase", async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), "rs-root-sym-"));
    const proj = path.join(base, "proj");
    const outside = path.join(base, "outside");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    try {
      await mkdir(proj, { recursive: true });
      await mkdir(outside, { recursive: true });
      await writeFile(path.join(outside, "secret.txt"), "top-secret", "utf8");
      await symlink(outside, path.join(proj, "out-link"), linkType);

      const copyKase: RecoveryCase = {
        name: "copy-out-link-secret",
        workspace: { copy: ["out-link/secret.txt"] },
        run: { command: process.execPath, args: ["-e", "process.exit(1)"] }
      };
      const copyRes = await runCase(baseConfig([copyKase]), copyKase, { configDir: proj });
      expect(copyRes.status).toBe("INTERNAL_ERROR");
      expect(copyRes.error).toContain("outside the project directory");

      vi.resetModules();
      vi.doMock("../../src/runner/workspace.js", async () => {
        const actual = await vi.importActual<typeof import("../../src/runner/workspace.js")>(
          "../../src/runner/workspace.js"
        );
        return {
          ...actual,
          createWorkspace: async (prefix?: string) => {
            const ws = await actual.createWorkspace(prefix);
            await symlink(outside, path.join(ws.dir, "root-link"), linkType);
            return ws;
          },
          // Exercise runner.ts's own resolveInWorkspaceReal guard on workspace.root directly.
          applyWorkspaceSpec: async () => undefined
        };
      });
      const { runCase: mockedRunCase } = await import("../../src/runner/runner.js");
      const rootKase: RecoveryCase = {
        name: "escaping-workspace-root-symlink",
        workspace: { root: "root-link" },
        run: { command: process.execPath, args: ["-e", "process.exit(1)"] }
      };
      const rootRes = await mockedRunCase(baseConfig([rootKase]), rootKase, { configDir: proj });
      expect(rootRes.status).toBe("INTERNAL_ERROR");
      expect(rootRes.error).toContain("outside the workspace");
    } finally {
      vi.doUnmock("../../src/runner/workspace.js");
      vi.resetModules();
      await rm(base, { recursive: true, force: true });
    }
  });
});
