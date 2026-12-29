import { execa, type Options as ExecaOptions } from "execa";
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { toConfigError } from "../config/loader.js";
import { parseDuration } from "../config/duration.js";
import { isPathInside, resolveInWorkspace, resolveInWorkspaceReal } from "../safety/paths.js";
import type { BackendLimits, StepSpec } from "../types/config.js";
import type { ExecutedCommand } from "../types/result.js";
import type { BackendRunOptions, ExecutionBackend } from "./backend.js";
import { resolveExecutable } from "./resolve-exe.js";

export type ContainerRuntime = "docker" | "podman";

const CONTAINER_WORKSPACE = "/workspace";
const HOST_OS_ENV_VARS = new Set(["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PATHEXT", "COMSPEC"]);
const VALID_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST_CLIENT_ENV_ALLOWLIST = [
  "PATH",
  "Path",
  "HOME",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "CONTAINER_HOST",
  "XDG_RUNTIME_DIR",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "PATHEXT",
  "COMSPEC",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA"
];
const PROTECTED_CLIENT_ENV_KEYS = new Set(HOST_CLIENT_ENV_ALLOWLIST.map((key) => key.toUpperCase()));

export function buildContainerClientEnv(
  hostEnv: NodeJS.ProcessEnv = process.env,
  forwardedEnv: Record<string, string> = {}
): Record<string, string> {
  const clientEnv: Record<string, string> = {};
  for (const key of HOST_CLIENT_ENV_ALLOWLIST) {
    const value = hostEnv[key];
    if (value !== undefined) clientEnv[key] = value;
  }
  for (const [key, value] of Object.entries(forwardedEnv)) {
    if (PROTECTED_CLIENT_ENV_KEYS.has(key.toUpperCase())) continue;
    clientEnv[key] = value;
  }
  return clientEnv;
}

export interface ContainerExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ContainerBackendOptions {
  runtime: ContainerRuntime;
  image: string;
  limits?: BackendLimits;
  exec?: (file: string, args: string[], options: ExecaOptions) => Promise<ContainerExecResult>;
  findExecutable?: (command: string, env: Record<string, string>) => string | null;
  resolveRealPath?: (target: string) => Promise<string>;
  cleanupTimeoutMs?: number;
  nameGenerator?: () => string;
}

export interface ContainerRunArgsInput {
  containerName: string;
  image: string;
  mountSource: string;
  containerCwd: string;
  command: string;
  args: string[];
  hasStdin: boolean;
  network?: "allow" | "deny" | "warn";
  limits?: BackendLimits;
  env: Record<string, string>;
}

function defaultContainerName(): string {
  return "recurspec-" + randomBytes(8).toString("hex");
}

function normalizeMountSource(hostPath: string): string {
  if (/[,\n\r\0]/.test(hostPath)) {
    throw new Error(
      "Refusing to mount workspace path containing comma, line break, or null byte: " + JSON.stringify(hostPath)
    );
  }
  return /^[A-Za-z]:\\/.test(hostPath) ? hostPath.replace(/\\/g, "/") : hostPath;
}

function isHostAbsolute(target: string): boolean {
  return path.isAbsolute(target) || /^[A-Za-z]:[\\/]/.test(target) || target.startsWith("\\\\");
}

function isContainerWorkspacePath(target: string): boolean {
  return path.posix.isAbsolute(target) && (target === CONTAINER_WORKSPACE || target.startsWith(CONTAINER_WORKSPACE + "/"));
}

function normalizeContainerCwd(target: string): string {
  const normalized = path.posix.normalize(target);
  if (normalized !== CONTAINER_WORKSPACE && !normalized.startsWith(CONTAINER_WORKSPACE + "/")) {
    throw new Error("Refusing container cwd outside /workspace: " + target);
  }
  if (/[\n\r\0]/.test(normalized)) {
    throw new Error("Refusing container cwd containing line breaks or null bytes.");
  }
  return normalized;
}

function toContainerSubpath(root: string, target: string): string {
  const rel = path.relative(root, target);
  if (rel === "") return CONTAINER_WORKSPACE;
  if (!isPathInside(root, target)) {
    throw new Error("Refusing to use a cwd outside the workspace: " + target);
  }
  const posixRel = rel.split(path.sep).join("/");
  return normalizeContainerCwd(CONTAINER_WORKSPACE + "/" + posixRel);
}

export function filterContainerEnv(env: Record<string, string>): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const upper = key.toUpperCase();
    // Strip protected host client keys as well as OS vars before building
    // docker/podman run args so -e DOCKER_HOST / -e HOME etc. are never
    // emitted (which would forward host values from clientEnv into the container).
    if (HOST_OS_ENV_VARS.has(upper) || PROTECTED_CLIENT_ENV_KEYS.has(upper)) continue;
    if (!VALID_ENV_KEY.test(key)) continue;
    filtered[key] = value;
  }
  return filtered;
}

export function buildContainerRunArgs(input: ContainerRunArgsInput): {
  args: string[];
  envKeys: string[];
} {
  if (!input.command || /[\n\r\0]/.test(input.command)) {
    throw new Error("Invalid command for container backend: command must be non-empty without line breaks or null bytes.");
  }
  const args: string[] = ["run", "--rm", "--name", input.containerName];
  if (input.hasStdin) args.push("-i");
  if (input.network === "deny") args.push("--network=none");
  if (input.limits?.cpus !== undefined) args.push("--cpus=" + String(input.limits.cpus));
  if (input.limits?.memory !== undefined) args.push("--memory=" + input.limits.memory);
  if (input.limits?.pids !== undefined) args.push("--pids-limit=" + String(input.limits.pids));
  args.push("--mount", "type=bind,src=" + input.mountSource + ",dst=" + CONTAINER_WORKSPACE);
  args.push("-w", input.containerCwd);

  const envKeys = Object.keys(input.env).sort();
  for (const key of envKeys) {
    // Pass only the variable name so secret values never appear in argv.
    args.push("-e", key);
  }

  args.push("--entrypoint", input.command, input.image, ...input.args);
  return { args, envKeys };
}

async function defaultExec(file: string, args: string[], options: ExecaOptions): Promise<ContainerExecResult> {
  try {
    const result = await execa(file, args, options);
    return {
      exitCode: result.exitCode ?? null,
      stdout: typeof result.stdout === "string" ? result.stdout : String(result.stdout ?? ""),
      stderr: typeof result.stderr === "string" ? result.stderr : String(result.stderr ?? ""),
      timedOut: (result as { timedOut?: unknown }).timedOut === true
    };
  } catch (err) {
    const anyErr = err as { timedOut?: boolean; stdout?: string; stderr?: string };
    if (anyErr.timedOut) {
      return {
        exitCode: null,
        stdout: typeof anyErr.stdout === "string" ? anyErr.stdout : "",
        stderr: typeof anyErr.stderr === "string" ? anyErr.stderr : "",
        timedOut: true
      };
    }
    throw err;
  }
}

export class ContainerBackend implements ExecutionBackend {
  readonly name: ContainerRuntime;
  readonly enforcesNetworkIsolation = true;
  readonly includeHostEnv = false;

  private readonly image: string;
  private readonly limits?: BackendLimits;
  private readonly exec: (file: string, args: string[], options: ExecaOptions) => Promise<ContainerExecResult>;
  private readonly findExecutable: (command: string, env: Record<string, string>) => string | null;
  private readonly resolveRealPath: (target: string) => Promise<string>;
  private readonly usesDefaultRealPath: boolean;
  private readonly cleanupTimeoutMs: number;
  private readonly nameGenerator: () => string;
  private readonly activeContainers = new Set<string>();
  private signalHandlersInstalled = false;

  private readonly onSignal = (signal: NodeJS.Signals): void => {
    void this.forceRemoveAll().finally(() => {
      this.uninstallSignalHandlers();
      process.kill(process.pid, signal);
    });
  };

  constructor(options: ContainerBackendOptions) {
    this.name = options.runtime;
    this.image = options.image;
    this.limits = options.limits;
    this.exec = options.exec ?? defaultExec;
    this.findExecutable = options.findExecutable ?? resolveExecutable;
    this.usesDefaultRealPath = options.resolveRealPath === undefined;
    this.resolveRealPath = options.resolveRealPath ?? ((target) => realpath(target));
    this.cleanupTimeoutMs = options.cleanupTimeoutMs ?? 5000;
    this.nameGenerator = options.nameGenerator ?? defaultContainerName;
  }

  async preflight(): Promise<void> {
    const hostEnv = process.env as Record<string, string>;
    if (this.findExecutable(this.name, hostEnv) === null) {
      throw toConfigError(
        "Container backend \"" + this.name + "\" was not found on PATH. " +
          "Install " + this.name + " or set backend.runtime: local explicitly. " +
          "RecurSpec will not silently downgrade to local execution."
      );
    }
    let info: ContainerExecResult;
    try {
      info = await this.exec(this.name, ["info"], {
        env: buildContainerClientEnv(process.env),
        extendEnv: false,
        timeout: 15000,
        reject: false,
        maxBuffer: 10 * 1024 * 1024,
        stripFinalNewline: false
      });
    } catch (err) {
      throw toConfigError(
        "Container runtime \"" + this.name + "\" is not reachable (" + String((err as Error).message) + "). " +
          "Start the " + this.name + " daemon/service or set backend.runtime: local explicitly. " +
          "RecurSpec will not silently downgrade to local execution."
      );
    }
    if (info.timedOut || info.exitCode !== 0) {
      const reason = info.timedOut
        ? "timed out"
        : (info.stderr.trim() || info.stdout.trim() || "exit code " + String(info.exitCode)).slice(0, 300);
      throw toConfigError(
        "Container runtime \"" + this.name + "\" is not reachable (" + reason + "). " +
          "Start the " + this.name + " daemon/service or set backend.runtime: local explicitly. " +
          "RecurSpec will not silently downgrade to local execution."
      );
    }
  }

  private async resolvePaths(stepCwd: string | undefined, baseCwd: string, workspaceDir: string): Promise<{
    mountSource: string;
    containerCwd: string;
  }> {
    const realWorkspace = await this.resolveRealPath(workspaceDir);
    const mountSource = normalizeMountSource(realWorkspace);

    if (!isPathInside(workspaceDir, baseCwd)) {
      throw new Error("Refusing to mount or use base cwd outside the isolated workspace: " + baseCwd);
    }
    const realBase = await this.resolveRealPath(baseCwd);
    if (!isPathInside(realWorkspace, realBase)) {
      throw new Error("Refusing to use a workspace root outside the isolated workspace: " + baseCwd);
    }

    if (!stepCwd) {
      return { mountSource, containerCwd: toContainerSubpath(realWorkspace, realBase) };
    }
    if (isContainerWorkspacePath(stepCwd)) {
      return { mountSource, containerCwd: normalizeContainerCwd(stepCwd) };
    }
    if (isHostAbsolute(stepCwd)) {
      throw new Error("Refusing host absolute cwd outside /workspace in container backend: " + stepCwd);
    }

    const resolved = resolveInWorkspace(baseCwd, stepCwd);
    if (this.usesDefaultRealPath) {
      await resolveInWorkspaceReal(baseCwd, stepCwd);
    }
    try {
      const realTarget = await this.resolveRealPath(resolved);
      if (!isPathInside(realWorkspace, realTarget)) {
        throw new Error("Refusing to use a cwd outside the workspace: " + stepCwd);
      }
      return { mountSource, containerCwd: toContainerSubpath(realWorkspace, realTarget) };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
    }
    let current = resolved;
    for (;;) {
      const parent = path.dirname(current);
      if (parent === current || !isPathInside(workspaceDir, current)) break;
      try {
        const realAncestor = await this.resolveRealPath(current);
        if (!isPathInside(realWorkspace, realAncestor)) {
          throw new Error("Refusing to use a cwd outside the workspace: " + stepCwd);
        }
        const suffix = path.relative(current, resolved);
        const mapped = suffix ? path.join(realAncestor, suffix) : realAncestor;
        return { mountSource, containerCwd: toContainerSubpath(realWorkspace, mapped) };
      } catch (ancestorErr) {
        const ancestorCode = (ancestorErr as NodeJS.ErrnoException).code;
        if (ancestorCode !== "ENOENT" && ancestorCode !== "ENOTDIR") throw ancestorErr;
      }
      current = parent;
    }
    return { mountSource, containerCwd: toContainerSubpath(workspaceDir, resolved) };
  }

  private installSignalHandlers(): void {
    if (this.signalHandlersInstalled) return;
    process.on("SIGINT", this.onSignal);
    process.on("SIGTERM", this.onSignal);
    this.signalHandlersInstalled = true;
  }

  private uninstallSignalHandlers(): void {
    if (!this.signalHandlersInstalled) return;
    process.off("SIGINT", this.onSignal);
    process.off("SIGTERM", this.onSignal);
    this.signalHandlersInstalled = false;
  }

  private trackContainer(name: string): void {
    this.activeContainers.add(name);
    this.installSignalHandlers();
  }

  private untrackContainer(name: string): void {
    this.activeContainers.delete(name);
    if (this.activeContainers.size === 0) this.uninstallSignalHandlers();
  }

  private async forceRemoveContainer(name: string): Promise<void> {
    try {
      await this.exec(this.name, ["rm", "-f", name], {
        env: buildContainerClientEnv(process.env),
        extendEnv: false,
        timeout: this.cleanupTimeoutMs,
        reject: false,
        maxBuffer: 1024 * 1024,
        stripFinalNewline: false
      });
    } catch {
      // Best-effort cleanup: container may already have been removed by --rm.
    }
  }

  private async forceRemoveAll(): Promise<void> {
    const names = [...this.activeContainers];
    await Promise.all(names.map((name) => this.forceRemoveContainer(name)));
    for (const name of names) this.untrackContainer(name);
  }

  async dispose(): Promise<void> {
    await this.forceRemoveAll();
    this.uninstallSignalHandlers();
  }

  async runStep(step: StepSpec, options: BackendRunOptions): Promise<ExecutedCommand> {
    if (options.shell === true) {
      throw new Error(
        "Container backend \"" + this.name + "\" does not support safety.shell: true. Use fixed argv commands with shell: false."
      );
    }

    const args = step.args ?? [];
    const timeoutMs = step.timeout ? parseDuration(step.timeout) : options.defaultTimeoutMs;
    const workspaceDir = options.workspaceDir ?? options.cwd;
    const { mountSource, containerCwd } = await this.resolvePaths(step.cwd, options.cwd, workspaceDir);
    const stdinInput = options.closeStdin
      ? undefined
      : step.stdin
        ? step.stdin.join("\n") + "\n"
        : options.stdinLines
          ? options.stdinLines.join("\n") + "\n"
          : undefined;
    const mergedEnv = filterContainerEnv({ ...(options.env ?? {}), ...(step.env ?? {}) });
    const containerName = this.nameGenerator();
    const { args: runArgs } = buildContainerRunArgs({
      containerName,
      image: this.image,
      mountSource,
      containerCwd,
      command: step.command,
      args,
      hasStdin: stdinInput !== undefined,
      network: options.network,
      limits: this.limits,
      env: mergedEnv
    });

    const clientEnv = buildContainerClientEnv(process.env, mergedEnv);

    const execaOptions: ExecaOptions = {
      env: clientEnv,
      extendEnv: false,
      timeout: timeoutMs,
      killSignal: "SIGTERM",
      forceKillAfterDelay: 5000,
      maxBuffer: 100 * 1024 * 1024,
      reject: false,
      stripFinalNewline: false,
      ...(options.closeStdin ? { stdio: ["ignore", "pipe", "pipe"] as const } : { input: stdinInput })
    };

    const started = Date.now();
    this.trackContainer(containerName);
    let cleaned = false;
    try {
      const result = await this.exec(this.name, runArgs, execaOptions);
      if (result.timedOut) {
        await this.forceRemoveContainer(containerName);
        cleaned = true;
      }
      return {
        command: step.command,
        args,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        durationMs: Date.now() - started,
        timedOut: result.timedOut,
        cwd: containerCwd
      };
    } catch (err) {
      if (!cleaned) {
        await this.forceRemoveContainer(containerName);
        cleaned = true;
      }
      throw err;
    } finally {
      this.untrackContainer(containerName);
    }
  }
}
