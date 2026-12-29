import type { RecoveryCase, RecurSpecConfig } from "../types/config.js";

const ALWAYS_PASSTHROUGH = ["PATH"];
const POSIX_PASSTHROUGH = ["HOME", "TMPDIR"];
const WINDOWS_PASSTHROUGH = ["SystemRoot", "WINDIR", "TEMP", "TMP", "PATHEXT", "COMSPEC"];

export interface BuildCaseEnvOptions {
  includeHostVars?: boolean;
}

/**
 * The minimal host environment a child process inherits: PATH plus the OS
 * variables executables need to start. Everything else in the parent
 * environment (tokens, API keys) stays out unless a case explicitly
 * inherits or sets it.
 */
export function buildHostEnv(
  parent: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ALWAYS_PASSTHROUGH) {
    const value = parent[name];
    if (value !== undefined) env[name] = value;
  }
  const osVars = process.platform === "win32" ? WINDOWS_PASSTHROUGH : POSIX_PASSTHROUGH;
  for (const name of osVars) {
    const value = parent[name];
    if (value !== undefined && env[name] === undefined) env[name] = value;
  }
  return env;
}

export function buildCaseEnv(
  config: RecurSpecConfig,
  kase: RecoveryCase,
  parent: NodeJS.ProcessEnv = process.env,
  options: BuildCaseEnvOptions = {},
): Record<string, string> {
  const includeHostVars = options.includeHostVars ?? true;
  const env: Record<string, string> = includeHostVars ? buildHostEnv(parent) : {};
  Object.assign(env, config.defaults?.env ?? {});
  for (const name of kase.inheritEnv ?? []) {
    const value = parent[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, kase.env ?? {});
  return env;
}
