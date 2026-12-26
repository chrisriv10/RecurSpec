import type { StepSpec } from "../types/config.js";
import type { ExecutedCommand } from "../types/result.js";
import type { BackendRunOptions, ExecutionBackend } from "./backend.js";
import { runStep } from "./process.js";
import { resolveExecutable } from "./resolve-exe.js";

export class LocalBackend implements ExecutionBackend {
  readonly name = "local" as const;
  readonly enforcesNetworkIsolation = false;
  readonly includeHostEnv = true;

  checkExecutable(command: string, env: Record<string, string>, cwd?: string): string | null {
    return resolveExecutable(command, env, cwd);
  }

  runStep(step: StepSpec, options: BackendRunOptions): Promise<ExecutedCommand> {
    return runStep(step, options);
  }
}
