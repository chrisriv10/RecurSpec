import { resolveConfig, toConfigError, toPosixRelativePath } from "./config/loader.js";
import { createBackend, resolveBackendConfig } from "./runner/backend.js";
import { runCase, runStepsBestEffort } from "./runner/runner.js";
import { buildRunResult } from "./reporting/summary.js";
import type { BackendSpec, RecurSpecConfig } from "./types/config.js";
import type { CaseResult, CaseSourceLocation, RunResult } from "./types/result.js";

export type {
  RecurSpecConfig,
  RecoveryCase,
  VerifySpec,
  VerifyCommandSpec,
  StepSpec,
  FailureSpec,
  SafetySpec,
  ExtractSpec,
  StructuredErrorSpec,
  AgentHygieneSpec,
  RecoveryCompletion,
  BackendRuntime,
  BackendLimits,
  BackendSpec
} from "./types/config.js";

export function defineConfig(config: RecurSpecConfig): RecurSpecConfig {
  return config;
}
export type { ExecutionBackend, ResolvedBackendConfig } from "./runner/backend.js";
export { resolveCompletionMode } from "./verify/verifier.js";
export type {
  CaseResult,
  CaseSourceLocation,
  BaselineCaseChange,
  BaselineDiff,
  RunResult,
  RunSummary,
  CaseStatus,
  ExecutedCommand,
  ExtractedAdvice,
  AdviceGroupInfo,
  CandidateExplanation,
  RecoveryDecision,
  SafetyEvaluation,
  VerificationDetail
} from "./types/result.js";
export type { RecoveryNode, RecoveryEdge, RecoveryTrace } from "./types/recovery.js";

export interface RunOptions {
  configPath?: string;
  cwd?: string;
  filterCases?: string[];
  filterTags?: string[];
  failFast?: boolean;
  seed?: number;
  verbose?: boolean;
  backend?: BackendSpec;
}

export interface FilteredSelection {
  config: RecurSpecConfig;
  configDir: string;
  configPath: string;
  cases: RecurSpecConfig["cases"];
  caseLocations?: Record<string, CaseSourceLocation>;
}

export async function selectCases(cwd: string, options: RunOptions = {}): Promise<FilteredSelection> {
  const loaded = await resolveConfig(cwd, options.configPath);
  let cases = loaded.config.cases;
  if (options.filterCases && options.filterCases.length > 0) {
    const wanted = new Set(options.filterCases);
    cases = cases.filter((c) => wanted.has(c.name));
  }
  if (options.filterTags && options.filterTags.length > 0) {
    const tags = new Set(options.filterTags);
    cases = cases.filter((c) => (c.tags ?? []).some((t) => tags.has(t)));
  }
  if (cases.length === 0 && ((options.filterCases?.length ?? 0) > 0 || (options.filterTags?.length ?? 0) > 0)) {
    throw toConfigError(
      "No cases matched the requested filter.\n\nAvailable cases:\n" +
        loaded.config.cases.map((c) => "  - " + c.name).join("\n") +
        "\n\nAdjust --case/--tag or drop the filter to run everything.",
      undefined,
      loaded.configPath
    );
  }
  return {
    config: loaded.config,
    configDir: loaded.configDir,
    configPath: loaded.configPath,
    cases,
    ...(loaded.caseLocations ? { caseLocations: loaded.caseLocations } : {})
  };
}

export async function runRecurSpec(options: RunOptions = {}): Promise<RunResult> {
  const cwd = options.cwd ?? process.cwd();
  const { config, configDir, cases, caseLocations } = await selectCases(cwd, options);
  const resolvedBackend = resolveBackendConfig(config, options.backend);
  const backend = createBackend(resolvedBackend);
  await backend.preflight?.();

  const results: CaseResult[] = [];
  const warnings: string[] = [];
  const base = { cwd: configDir, env: { ...process.env } as Record<string, string>, defaultTimeoutMs: 30000, shell: false };

  try {
    // Suite-level hooks operate on configDir on the host (no isolated case workspace).
    await runStepsBestEffort(config.beforeAll, base, warnings, "beforeAll");

    for (const kase of cases) {
      const loc = caseLocations?.[kase.name];
      const source = loc ? { file: toPosixRelativePath(loc.file, cwd), line: loc.line } : undefined;
      const result = await runCase(config, kase, {
        configDir,
        seed: options.seed,
        verbose: options.verbose,
        backend,
        ...(source ? { source } : {})
      });
      results.push(result);
      if (options.failFast && result.status !== "PASS" && !result.knownBroken) break;
    }

    await runStepsBestEffort(config.afterAll, base, warnings, "afterAll");
  } finally {
    await backend.dispose?.();
  }

  return buildRunResult(results, warnings, options.seed);
}
