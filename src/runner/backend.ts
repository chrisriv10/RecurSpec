import { toConfigError } from "../config/loader.js";
import type { BackendLimits, BackendRuntime, BackendSpec, RecurSpecConfig, StepSpec } from "../types/config.js";
import type { ExecutedCommand } from "../types/result.js";
import { ContainerBackend } from "./container-backend.js";
import { LocalBackend } from "./local-backend.js";
import type { RunStepOptions } from "./process.js";

const VALID_RUNTIMES: readonly BackendRuntime[] = ["local", "docker", "podman"];
const MEMORY_PATTERN = /^\d+(\.\d+)?[bkmgBKMG]?$/;
const CPU_STRING_PATTERN = /^\d+(\.\d+)?$/;

export interface ResolvedBackendConfig {
  runtime: BackendRuntime;
  image?: string;
  limits?: BackendLimits;
}

export interface BackendRunOptions extends RunStepOptions {
  workspaceDir?: string;
  network?: "allow" | "deny" | "warn";
}

export interface ExecutionBackend {
  readonly name: BackendRuntime;
  readonly enforcesNetworkIsolation: boolean;
  readonly includeHostEnv: boolean;
  preflight?(): Promise<void>;
  checkExecutable?(command: string, env: Record<string, string>, cwd?: string): string | null;
  runStep(step: StepSpec, options: BackendRunOptions): Promise<ExecutedCommand>;
  dispose?(): Promise<void>;
}

function validateLimits(limits: BackendLimits): BackendLimits | undefined {
  const out: BackendLimits = {};
  if (limits.cpus !== undefined) {
    if (typeof limits.cpus === "number") {
      if (!Number.isFinite(limits.cpus) || limits.cpus <= 0) {
        throw toConfigError("Invalid backend.limits.cpus: expected a positive number.");
      }
      out.cpus = limits.cpus;
    } else if (CPU_STRING_PATTERN.test(limits.cpus) && Number(limits.cpus) > 0) {
      out.cpus = limits.cpus;
    } else {
      throw toConfigError(
        "Invalid backend.limits.cpus " + JSON.stringify(limits.cpus) + ": expected a positive number like \"1\" or \"0.5\"."
      );
    }
  }
  if (limits.memory !== undefined) {
    if (!MEMORY_PATTERN.test(limits.memory)) {
      throw toConfigError(
        "Invalid backend.limits.memory " + JSON.stringify(limits.memory) + ": expected a size like 256m, 512m, or 1g."
      );
    }
    out.memory = limits.memory;
  }
  if (limits.pids !== undefined) {
    if (!Number.isInteger(limits.pids) || limits.pids <= 0) {
      throw toConfigError(
        "Invalid backend.limits.pids " + JSON.stringify(limits.pids) + ": expected a positive integer."
      );
    }
    out.pids = limits.pids;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function resolveBackendConfig(
  config: Pick<RecurSpecConfig, "backend">,
  override?: BackendSpec
): ResolvedBackendConfig {
  const base = config.backend ?? {};
  const runtimeRaw = (override?.runtime ?? base.runtime ?? "local") as string;
  if (!(VALID_RUNTIMES as readonly string[]).includes(runtimeRaw)) {
    throw toConfigError(
      "Unknown backend runtime " + JSON.stringify(runtimeRaw) + ". Expected local, docker, or podman."
    );
  }
  const runtime = runtimeRaw as BackendRuntime;
  const image = override?.image ?? base.image;
  const mergedLimits: BackendLimits = {
    ...(base.limits ?? {}),
    ...(override?.limits ?? {})
  };
  const limits = validateLimits(mergedLimits);

  if (runtime !== "local") {
    if (!image || image.trim().length === 0) {
      throw toConfigError(
        "Container backend \"" + runtime + "\" requires an image. Set backend.image in recurspec.yml or pass --image <image>."
      );
    }
    if (image.startsWith("-") || /\s|\0/.test(image)) {
      throw toConfigError(
        "Invalid backend.image " + JSON.stringify(image) + ": image must not start with \"-\" or contain whitespace/null bytes."
      );
    }
  }

  return {
    runtime,
    ...(image !== undefined ? { image } : {}),
    ...(limits !== undefined ? { limits } : {})
  };
}

export function createBackend(resolved: ResolvedBackendConfig): ExecutionBackend {
  if (resolved.runtime === "local") {
    return new LocalBackend();
  }
  if (!resolved.image) {
    throw toConfigError(
      "Container backend \"" + resolved.runtime + "\" requires an image. Set backend.image in recurspec.yml or pass --image <image>."
    );
  }
  return new ContainerBackend({
    runtime: resolved.runtime,
    image: resolved.image,
    limits: resolved.limits
  });
}
