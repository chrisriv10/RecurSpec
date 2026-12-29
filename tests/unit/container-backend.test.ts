import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Options as ExecaOptions } from "execa";
import { describe, expect, it } from "vitest";
import { resolveBackendConfig } from "../../src/runner/backend.js";
import {
  ContainerBackend,
  buildContainerRunArgs,
  filterContainerEnv,
  type ContainerExecResult
} from "../../src/runner/container-backend.js";
import { buildCaseEnv } from "../../src/runner/env.js";
import { networkWarning } from "../../src/safety/policy.js";

const execFileAsync = promisify(execFile);

interface RecordedCall {
  file: string;
  args: string[];
  options: ExecaOptions;
}

function makeFakeExec(
  handler: (file: string, args: string[], options: ExecaOptions) => Promise<ContainerExecResult>
): { calls: RecordedCall[]; exec: (file: string, args: string[], options: ExecaOptions) => Promise<ContainerExecResult> } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    exec: async (file, args, options) => {
      calls.push({ file, args, options });
      return handler(file, args, options);
    }
  };
}

const OK: ContainerExecResult = { exitCode: 0, stdout: "", stderr: "", timedOut: false };

describe("resolveBackendConfig", () => {
  it("defaults to local when unset", () => {
    expect(resolveBackendConfig({})).toEqual({ runtime: "local" });
  });

  it("merges CLI/RunOptions overrides over config backend", () => {
    const resolved = resolveBackendConfig(
      { backend: { runtime: "docker", image: "node:22", limits: { cpus: "1", memory: "256m" } } },
      { runtime: "podman", limits: { memory: "512m", pids: 64 } }
    );
    expect(resolved).toEqual({
      runtime: "podman",
      image: "node:22",
      limits: { cpus: "1", memory: "512m", pids: 64 }
    });
  });

  it("fails with ConfigError when docker/podman lacks an image after overrides", () => {
    expect(() => resolveBackendConfig({ backend: { runtime: "docker" } })).toThrow(/requires an image/);
    expect(() => resolveBackendConfig({}, { runtime: "podman" })).toThrow(/requires an image/);
    expect(resolveBackendConfig({ backend: { runtime: "docker" } }, { image: "alpine:3.20" }).image).toBe("alpine:3.20");
  });

  it("rejects invalid runtimes, image flags, and resource limits", () => {
    expect(() => resolveBackendConfig({}, { runtime: "lxc" as "local" })).toThrow(/Unknown backend runtime/);
    expect(() => resolveBackendConfig({}, { runtime: "docker", image: "--privileged" })).toThrow(/Invalid backend\.image/);
    expect(() => resolveBackendConfig({}, { runtime: "docker", image: "node 22" })).toThrow(/Invalid backend\.image/);
    expect(() => resolveBackendConfig({ backend: { limits: { cpus: "0" } } })).toThrow(/cpus/);
    expect(() => resolveBackendConfig({ backend: { limits: { memory: "lots" } } })).toThrow(/memory/);
    expect(() => resolveBackendConfig({ backend: { limits: { pids: -1 } } })).toThrow(/pids/);
  });
});

describe("buildContainerRunArgs and filterContainerEnv", () => {
  it("constructs safe argv with --network=none, limits, mount, cwd, -e KEY, and --entrypoint", () => {
    const env = filterContainerEnv({
      PATH: "/usr/bin",
      SystemRoot: "C:\\Windows",
      WINDIR: "C:\\Windows",
      TEMP: "C:\\Temp",
      TMP: "C:\\Temp",
      PATHEXT: ".EXE",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      API_TOKEN: "super-secret-value",
      APP_MODE: "ci"
    });
    expect(env).toEqual({ API_TOKEN: "super-secret-value", APP_MODE: "ci" });

    const { args, envKeys } = buildContainerRunArgs({
      containerName: "recurspec-deadbeef",
      image: "node:22-alpine",
      mountSource: "C:/Temp/ws",
      containerCwd: "/workspace/sub",
      command: "node",
      args: ["app.mjs", "--flag"],
      hasStdin: true,
      network: "deny",
      limits: { cpus: "1.5", memory: "512m", pids: 128 },
      env
    });

    expect(envKeys).toEqual(["APP_MODE", "API_TOKEN"].sort());
    expect(args).toEqual([
      "run",
      "--rm",
      "--name",
      "recurspec-deadbeef",
      "-i",
      "--network=none",
      "--cpus=1.5",
      "--memory=512m",
      "--pids-limit=128",
      "--mount",
      "type=bind,src=C:/Temp/ws,dst=/workspace",
      "-w",
      "/workspace/sub",
      "-e",
      "API_TOKEN",
      "-e",
      "APP_MODE",
      "--entrypoint",
      "node",
      "node:22-alpine",
      "app.mjs",
      "--flag"
    ]);
    expect(args.join(" ")).not.toContain("super-secret-value");
  });

  it("omits --network=none when network is allow or warn and omits -i without stdin", () => {
    const allowed = buildContainerRunArgs({
      containerName: "c1",
      image: "alpine:3.20",
      mountSource: "/tmp/ws",
      containerCwd: "/workspace",
      command: "echo",
      args: ["hi"],
      hasStdin: false,
      network: "allow",
      env: {}
    });
    expect(allowed.args).not.toContain("--network=none");
    expect(allowed.args).not.toContain("-i");

    const warned = buildContainerRunArgs({
      containerName: "c2",
      image: "alpine:3.20",
      mountSource: "/tmp/ws",
      containerCwd: "/workspace",
      command: "echo",
      args: ["hi"],
      hasStdin: false,
      network: "warn",
      env: {}
    });
    expect(warned.args).not.toContain("--network=none");
  });

  it("excludes host OS vars when buildCaseEnv runs for containers", () => {
    const env = buildCaseEnv(
      { version: 1, cases: [] },
      { name: "c", run: { command: "node" }, env: { CUSTOM: "1" } },
      {
        PATH: "C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        WINDIR: "C:\\Windows",
        TEMP: "C:\\Temp",
        TMP: "C:\\Temp",
        PATHEXT: ".EXE",
        COMSPEC: "C:\\Windows\\System32\\cmd.exe"
      },
      { includeHostVars: false }
    );
    expect(env).toEqual({ CUSTOM: "1" });
  });
});

describe("ContainerBackend execution, containment, and cleanup", () => {
  it("supports both docker and podman and stores secret env values only in execaOptions.env", async () => {
    for (const runtime of ["docker", "podman"] as const) {
      const fake = makeFakeExec(async () => ({ exitCode: 0, stdout: "ok\n", stderr: "", timedOut: false }));
      const ws = "/tmp/rs-ws";
      const backend = new ContainerBackend({
        runtime,
        image: "node:22-alpine",
        limits: { cpus: 1, memory: "256m", pids: 64 },
        exec: fake.exec,
        resolveRealPath: async (p) => p,
        nameGenerator: () => "recurspec-test-1"
      });
      const result = await backend.runStep(
        { command: "node", args: ["ok.mjs"], cwd: "sub" },
        {
          workspaceDir: ws,
          cwd: ws,
          env: { PATH: "/host/bin", SECRET_KEY: "s3cr3t-val" },
          defaultTimeoutMs: 5000,
          network: "deny"
        }
      );
      expect(result.exitCode).toBe(0);
      expect(result.command).toBe("node");
      expect(result.cwd).toBe("/workspace/sub");
      expect(fake.calls).toHaveLength(1);
      const call = fake.calls[0] as RecordedCall;
      expect(call.file).toBe(runtime);
      expect(call.args).toContain("--network=none");
      expect(call.args).toContain("type=bind,src=/tmp/rs-ws,dst=/workspace");
      expect(call.args).toContain("/workspace/sub");
      expect(call.args).toContain("-e");
      expect(call.args).toContain("SECRET_KEY");
      expect(call.args.join(" ")).not.toContain("s3cr3t-val");
      expect((call.options.env as Record<string, string>)["SECRET_KEY"]).toBe("s3cr3t-val");
      expect(call.options.extendEnv).toBe(false);
    }
  });

  it("isolates host client env with extendEnv: false and strips protected host keys before -e args", async () => {
    const prevSecret = process.env["RECURSPEC_HOST_ONLY_SECRET"];
    const prevDockerHost = process.env["DOCKER_HOST"];
    const prevHome = process.env["HOME"];
    process.env["RECURSPEC_HOST_ONLY_SECRET"] = "do-not-leak";
    process.env["DOCKER_HOST"] = "unix:///var/run/docker.sock";
    process.env["HOME"] = "/home/host-user";
    try {
      const fake = makeFakeExec(async () => OK);
      const backend = new ContainerBackend({
        runtime: "docker",
        image: "node:22-alpine",
        exec: fake.exec,
        findExecutable: () => "/usr/bin/docker",
        resolveRealPath: async (p) => p,
        nameGenerator: () => "recurspec-env-guard"
      });
      await backend.preflight();
      await backend.runStep(
        {
          command: "node",
          args: ["-v"],
          env: {
            DOCKER_HOST: "tcp://evil.invalid:2375",
            DOCKER_CONTEXT: "evil",
            DOCKER_CONFIG: "/tmp/evil",
            CONTAINER_HOST: "tcp://evil.invalid:2376",
            PATH: "/tmp/evil-bin",
            HOME: "/tmp/evil-home",
            APP_SECRET: "in-env-only"
          }
        },
        { workspaceDir: "/tmp/rs-ws", cwd: "/tmp/rs-ws", defaultTimeoutMs: 5000 }
      );

      const preflightCall = fake.calls[0] as RecordedCall;
      expect(preflightCall.options.extendEnv).toBe(false);
      expect((preflightCall.options.env as Record<string, string>)["RECURSPEC_HOST_ONLY_SECRET"]).toBeUndefined();

      const runCall = fake.calls[1] as RecordedCall;
      const runEnv = runCall.options.env as Record<string, string>;
      expect(runCall.options.extendEnv).toBe(false);
      expect(runEnv["RECURSPEC_HOST_ONLY_SECRET"]).toBeUndefined();
      expect(runEnv["DOCKER_HOST"]).toBe("unix:///var/run/docker.sock");
      expect(runEnv["DOCKER_CONTEXT"]).not.toBe("evil");
      expect(runEnv["DOCKER_CONFIG"]).not.toBe("/tmp/evil");
      expect(runEnv["CONTAINER_HOST"]).not.toBe("tcp://evil.invalid:2376");
      expect(runEnv["PATH"]).not.toBe("/tmp/evil-bin");
      expect(runEnv["HOME"]).toBe("/home/host-user");
      expect(runEnv["APP_SECRET"]).toBe("in-env-only");
      for (const forbidden of ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "CONTAINER_HOST", "PATH", "HOME"]) {
        expect(runCall.args).not.toContain(forbidden);
      }
      expect(runCall.args).toContain("-e");
      expect(runCall.args).toContain("APP_SECRET");
      expect(runCall.args.join(" ")).not.toContain("in-env-only");

      // Also verify forceRemoveContainer() passes extendEnv: false without host secrets.
      const timeoutFake = makeFakeExec(async (_file, args) =>
        args[0] === "run" ? { exitCode: null, stdout: "", stderr: "", timedOut: true } : OK
      );
      const timeoutBackend = new ContainerBackend({
        runtime: "docker",
        image: "node:22-alpine",
        exec: timeoutFake.exec,
        resolveRealPath: async (p) => p,
        nameGenerator: () => "recurspec-rm-guard"
      });
      await timeoutBackend.runStep(
        { command: "node", args: ["-v"] },
        { workspaceDir: "/tmp/rs-ws", cwd: "/tmp/rs-ws", defaultTimeoutMs: 5000 }
      );
      const rmCall = timeoutFake.calls[1] as RecordedCall;
      expect(rmCall.args).toEqual(["rm", "-f", "recurspec-rm-guard"]);
      expect(rmCall.options.extendEnv).toBe(false);
      expect((rmCall.options.env as Record<string, string>)["RECURSPEC_HOST_ONLY_SECRET"]).toBeUndefined();
    } finally {
      if (prevSecret === undefined) delete process.env["RECURSPEC_HOST_ONLY_SECRET"];
      else process.env["RECURSPEC_HOST_ONLY_SECRET"] = prevSecret;
      if (prevDockerHost === undefined) delete process.env["DOCKER_HOST"];
      else process.env["DOCKER_HOST"] = prevDockerHost;
      if (prevHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = prevHome;
    }
  });

  it("normalizes Windows drive-letter mount paths and rejects commas/control chars", async () => {
    const fake = makeFakeExec(async () => OK);
    const backend = new ContainerBackend({
      runtime: "docker",
      image: "node:22-alpine",
      exec: fake.exec,
      resolveRealPath: async () => "C:\\Users\\test\\AppData\\Local\\Temp\\ws-1",
      nameGenerator: () => "recurspec-win"
    });
    await backend.runStep(
      { command: "node", args: ["-v"] },
      { workspaceDir: "C:\\Users\\test\\AppData\\Local\\Temp\\ws-1", cwd: "C:\\Users\\test\\AppData\\Local\\Temp\\ws-1", defaultTimeoutMs: 5000 }
    );
    expect(fake.calls[0]?.args).toContain("type=bind,src=C:/Users/test/AppData/Local/Temp/ws-1,dst=/workspace");

    const commaBackend = new ContainerBackend({
      runtime: "docker",
      image: "node:22-alpine",
      exec: fake.exec,
      resolveRealPath: async () => "/tmp/bad,dir"
    });
    await expect(
      commaBackend.runStep({ command: "node" }, { workspaceDir: "/tmp/bad,dir", cwd: "/tmp/bad,dir", defaultTimeoutMs: 5000 })
    ).rejects.toThrow(/comma/i);

    const newlineBackend = new ContainerBackend({
      runtime: "docker",
      image: "node:22-alpine",
      exec: fake.exec,
      resolveRealPath: async () => "/tmp/bad\ndir"
    });
    await expect(
      newlineBackend.runStep({ command: "node" }, { workspaceDir: "/tmp/bad\ndir", cwd: "/tmp/bad\ndir", defaultTimeoutMs: 5000 })
    ).rejects.toThrow(/comma, line break, or null byte/i);
  });

  it("refuses host absolute cwd, /workspace traversal, relative escapes, and symlink escapes", async (ctx) => {
    const ws = await mkdtemp(path.join(tmpdir(), "rs-cb-ws-"));
    const outside = await mkdtemp(path.join(tmpdir(), "rs-cb-out-"));
    try {
      await mkdir(path.join(ws, "sub"), { recursive: true });
      let symlinkCreated = false;
      try {
        await symlink(outside, path.join(ws, "escape-link"), "junction");
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }

      const fake = makeFakeExec(async () => OK);
      const backend = new ContainerBackend({
        runtime: "docker",
        image: "node:22-alpine",
        exec: fake.exec
      });

      await expect(
        backend.runStep({ command: "node", cwd: "/etc" }, { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 })
      ).rejects.toThrow(/host absolute cwd outside \/workspace/);

      await expect(
        backend.runStep({ command: "node", cwd: "C:\\Windows" }, { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 })
      ).rejects.toThrow(/host absolute cwd outside \/workspace/);

      await expect(
        backend.runStep({ command: "node", cwd: "/workspace/../etc" }, { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 })
      ).rejects.toThrow(/outside \/workspace/);

      await expect(
        backend.runStep({ command: "node", cwd: ".." }, { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 })
      ).rejects.toThrow(/outside the workspace/);

      if (symlinkCreated) {
        await expect(
          backend.runStep({ command: "node", cwd: "escape-link" }, { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 })
        ).rejects.toThrow(/outside the workspace/);
      } else {
        ctx.skip();
      }

      await backend.runStep(
        { command: "node", cwd: "/workspace/sub" },
        { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 }
      );
      expect(fake.calls[0]?.args).toContain("/workspace/sub");
    } finally {
      await rm(ws, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("explicitly rejects safety.shell: true", async () => {
    const fake = makeFakeExec(async () => OK);
    const backend = new ContainerBackend({ runtime: "docker", image: "node:22-alpine", exec: fake.exec });
    await expect(
      backend.runStep({ command: "node" }, { workspaceDir: "/tmp/ws", cwd: "/tmp/ws", defaultTimeoutMs: 5000, shell: true })
    ).rejects.toThrow(/does not support safety\.shell: true/);
    expect(fake.calls).toHaveLength(0);
  });

  it("cleans up containers with rm -f on timeout, error, and dispose()", async () => {
    const timeoutFake = makeFakeExec(async (_file, args) => {
      if (args[0] === "run") return { exitCode: null, stdout: "", stderr: "", timedOut: true };
      return OK;
    });
    const timeoutBackend = new ContainerBackend({
      runtime: "docker",
      image: "node:22-alpine",
      exec: timeoutFake.exec,
      resolveRealPath: async (p) => p,
      nameGenerator: () => "recurspec-timeout"
    });
    const timed = await timeoutBackend.runStep(
      { command: "sleep", args: ["10"] },
      { workspaceDir: "/tmp/ws", cwd: "/tmp/ws", defaultTimeoutMs: 100 }
    );
    expect(timed.timedOut).toBe(true);
    expect(timeoutFake.calls.map((c) => c.args.slice(0, 3))).toEqual([
      ["run", "--rm", "--name"],
      ["rm", "-f", "recurspec-timeout"]
    ]);

    const errFake = makeFakeExec(async (_file, args) => {
      if (args[0] === "run") throw new Error("boom");
      return OK;
    });
    const errBackend = new ContainerBackend({
      runtime: "podman",
      image: "node:22-alpine",
      exec: errFake.exec,
      resolveRealPath: async (p) => p,
      nameGenerator: () => "recurspec-err"
    });
    await expect(
      errBackend.runStep({ command: "node" }, { workspaceDir: "/tmp/ws", cwd: "/tmp/ws", defaultTimeoutMs: 1000 })
    ).rejects.toThrow("boom");
    expect(errFake.calls.map((c) => c.args.slice(0, 3))).toEqual([
      ["run", "--rm", "--name"],
      ["rm", "-f", "recurspec-err"]
    ]);

    const listenersBefore = process.listenerCount("SIGINT");
    await errBackend.dispose();
    expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
  });

  it("fails loudly in preflight when runtime binary is missing or daemon is unreachable", async () => {
    const missing = new ContainerBackend({
      runtime: "docker",
      image: "node:22-alpine",
      findExecutable: () => null
    });
    await expect(missing.preflight()).rejects.toThrow(/was not found on PATH.*will not silently downgrade/s);

    const unreachable = new ContainerBackend({
      runtime: "podman",
      image: "node:22-alpine",
      findExecutable: () => "/usr/bin/podman",
      exec: async () => ({ exitCode: 1, stdout: "", stderr: "cannot connect to socket", timedOut: false })
    });
    await expect(unreachable.preflight()).rejects.toThrow(/is not reachable.*cannot connect to socket/s);
  });

  it("rejects container step.cwd with nonexistent child or dangling symlink escaping workspace", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "rs-cb-sym-"));
    const ws = path.join(base, "ws");
    const outside = path.join(base, "outside");
    try {
      await mkdir(ws, { recursive: true });
      await mkdir(outside, { recursive: true });
      const linkType = process.platform === "win32" ? "junction" : "dir";
      await symlink(outside, path.join(ws, "escape"), linkType);
      const fake = makeFakeExec(async () => OK);
      const backend = new ContainerBackend({ runtime: "docker", image: "node:22-alpine", exec: fake.exec });
      await expect(
        backend.runStep(
          { command: "node", cwd: "escape/does-not-exist" },
          { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 }
        )
      ).rejects.toThrow(/outside the workspace/);
      expect(fake.calls).toHaveLength(0);

      // Test dangling symlink pointing outside workspace where OS allows file symlinks.
      try {
        await symlink(path.join(outside, "missing-dir"), path.join(ws, "dangling"), "dir");
        await expect(
          backend.runStep(
            { command: "node", cwd: "dangling" },
            { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 5000 }
          )
        ).rejects.toThrow(/outside the workspace/);
        expect(fake.calls).toHaveLength(0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("emits networkWarning only when backend cannot enforce network: deny", () => {
    expect(networkWarning("deny", false)).toContain("advisory-only");
    expect(networkWarning("deny", true)).toBeNull();
    expect(networkWarning("allow", false)).toBeNull();
  });
});

async function detectLinuxContainerRuntime(): Promise<{ runtime: "docker" | "podman" } | { skipReason: string }> {
  let sawWindowsOnly = false;
  for (const runtime of ["docker", "podman"] as const) {
    try {
      const info = await execFileAsync(runtime, ["info"], { timeout: 10000 });
      if (/^\s*OSType:\s*windows\s*$/im.test(info.stdout)) {
        sawWindowsOnly = true;
        continue;
      }
      return { runtime };
    } catch {
      continue;
    }
  }
  return {
    skipReason: sawWindowsOnly
      ? "SKIP live container test: container daemon runs Windows containers only (node:22-alpine requires Linux containers)."
      : "SKIP live container test: neither docker nor podman is installed and running on this host."
  };
}

describe("container backend live network isolation", () => {
  it("enforces --network=none inside a real container when docker or podman is available", async (ctx) => {
    const detected = await detectLinuxContainerRuntime();
    if ("skipReason" in detected) {
      console.info(detected.skipReason);
      ctx.skip();
      return;
    }
    const { runtime } = detected;
    const ws = await mkdtemp(path.join(tmpdir(), "rs-live-container-"));
    try {
      const backend = new ContainerBackend({ runtime, image: "node:22-alpine" });
      await backend.preflight();
      const res = await backend.runStep(
        {
          command: "node",
          args: [
            "-e",
            "fetch('https://example.com').then(()=>process.exit(1),()=>process.exit(0))"
          ]
        },
        { workspaceDir: ws, cwd: ws, defaultTimeoutMs: 30000, network: "deny" }
      );
      expect(res.exitCode, "stderr: " + res.stderr + "\nstdout: " + res.stdout).toBe(0);
      await backend.dispose();
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
