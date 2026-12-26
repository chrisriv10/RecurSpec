import { execa, type Options as ExecaOptions } from "execa";
import { execFile } from "node:child_process";
import path from "node:path";
import { parseDuration } from "../config/duration.js";
import { resolveInWorkspaceReal } from "../safety/paths.js";
import type { ExecutedCommand } from "../types/result.js";
import type { StepSpec } from "../types/config.js";

export interface RunStepOptions {
  cwd: string;
  env?: Record<string, string>;
  defaultTimeoutMs: number;
  stdinLines?: string[];
  closeStdin?: boolean;
  shell?: boolean;
}

const INTERACTIVE_HINTS: RegExp[] = [
  /password\s*:/i,
  /enter\s+passphrase/i,
  /\(y\/n\)/i,
  /\[y\/n\]/i,
  /press\s+enter/i,
  /select\s+an\s+option/i
];

export function looksInteractive(output: string): boolean {
  return INTERACTIVE_HINTS.some((re) => re.test(output));
}

async function resolveStepCwd(stepCwd: string | undefined, baseCwd: string): Promise<string> {
  if (!stepCwd) return baseCwd;
  // Absolute paths keep their explicitly documented meaning. Relative paths
  // are contained by the case base cwd (lexically and after realpath lookup)
  // so `..` and symlinks/junctions cannot escape the isolated workspace.
  if (path.isAbsolute(stepCwd)) return stepCwd;
  return resolveInWorkspaceReal(baseCwd, stepCwd);
}

function sendPosixGroupSignal(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process or group already exited.
    }
  }
}

async function killProcessTree(pid: number | undefined): Promise<void> {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      execFile(
        "taskkill",
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 5000 },
        () => resolve()
      );
    });
    return;
  }
  sendPosixGroupSignal(pid, "SIGTERM");
}

export async function runStep(step: StepSpec, options: RunStepOptions): Promise<ExecutedCommand> {
  const args = step.args ?? [];
  const timeoutMs = step.timeout ? parseDuration(step.timeout) : options.defaultTimeoutMs;
  // Relative step cwd is resolved against the case base cwd (the isolated
  // workspace), never against the RecurSpec process cwd.
  const cwd = await resolveStepCwd(step.cwd, options.cwd);
  const started = Date.now();
  const stdinInput = options.closeStdin
    ? undefined
    : step.stdin
      ? step.stdin.join("\n") + "\n"
      : options.stdinLines
        ? options.stdinLines.join("\n") + "\n"
        : undefined;

  const isPosix = process.platform !== "win32";
  const execaOptions: ExecaOptions = {
    cwd,
    // Do not merge parent process.env implicitly; callers construct the exact
    // allowlisted environment via buildCaseEnv (or pass explicit env).
    extendEnv: false,
    env: { ...(options.env ?? {}), ...(step.env ?? {}) } as Record<string, string>,
    // Own process group on POSIX so timeout kills descendant processes too.
    detached: isPosix,
    // 100 MiB cap: large diagnostics must not exhaust memory or deadlock.
    maxBuffer: 100 * 1024 * 1024,
    reject: false,
    stripFinalNewline: false,
    ...(options.closeStdin ? { stdio: ["ignore", "pipe", "pipe"] as const } : { input: stdinInput }),
    shell: options.shell === true ? true : undefined
  };

  const subprocess = execa(step.command, args, execaOptions);
  let timedOut = false;
  let killPromise: Promise<void> | undefined;
  let forceKillTimer: NodeJS.Timeout | undefined;
  const timeoutTimer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          const pid = subprocess.pid;
          killPromise = killProcessTree(pid);
          if (isPosix && pid !== undefined) {
            forceKillTimer = setTimeout(() => sendPosixGroupSignal(pid, "SIGKILL"), 500);
            forceKillTimer.unref?.();
          }
        }, timeoutMs)
      : undefined;

  try {
    const result = await subprocess;
    if (killPromise) await killPromise;
    if (timedOut && isPosix && subprocess.pid !== undefined) {
      // Ensure stubborn descendants ignoring SIGTERM do not survive timeout.
      sendPosixGroupSignal(subprocess.pid, "SIGKILL");
    }
    return {
      command: step.command,
      args,
      exitCode: timedOut ? null : (result.exitCode ?? null),
      stdout: typeof result.stdout === "string" ? result.stdout : String(result.stdout ?? ""),
      stderr: typeof result.stderr === "string" ? result.stderr : String(result.stderr ?? ""),
      durationMs: Date.now() - started,
      timedOut,
      cwd
    };
  } catch (err) {
    if (killPromise) await killPromise;
    if (timedOut) {
      const anyErr = err as { stdout?: string; stderr?: string };
      return {
        command: step.command,
        args,
        exitCode: null,
        stdout: typeof anyErr.stdout === "string" ? anyErr.stdout : "",
        stderr: typeof anyErr.stderr === "string" ? anyErr.stderr : "",
        durationMs: Date.now() - started,
        timedOut: true,
        cwd
      };
    }
    throw err;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (forceKillTimer) clearTimeout(forceKillTimer);
  }
}

