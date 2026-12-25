import { resolveConfig, toConfigError } from "./config/loader.js";
import { runCase, runStepsBestEffort } from "./runner/runner.js";
import { buildRunResult } from "./reporting/summary.js";
import type { RecurSpecConfig } from "./types/config.js";
import type { CaseResult, RunResult } from "./types/result.js";

export type {
  RecurSpecConfig,
  RecoveryCase,
  VerifySpec,
  VerifyCommandSpec,
  StepSpec,
  FailureSpec,
  SafetySpec,
  RecoveryCompletion
} from "./types/config.js";
export { resolveCompletionMode } from "./verify/verifier.js";
export type {
  CaseResult,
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
}

export interface FilteredSelection {
  config: RecurSpecConfig;
  configDir: string;
  configPath: string;
  cases: RecurSpecConfig["cases"];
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
  return { config: loaded.config, configDir: loaded.configDir, configPath: loaded.configPath, cases };
}

export async function runRecurSpec(options: RunOptions = {}): Promise<RunResult> {
  const cwd = options.cwd ?? process.cwd();
  const { config, configDir, cases } = await selectCases(cwd, options);
  const results: CaseResult[] = [];
  const warnings: string[] = [];
  const base = { cwd: configDir, env: { ...process.env } as Record<string, string>, defaultTimeoutMs: 30000, shell: false };

  await runStepsBestEffort(config.beforeAll, base, warnings, "beforeAll");

  for (const kase of cases) {
    const result = await runCase(config, kase, { configDir, seed: options.seed, verbose: options.verbose });
    results.push(result);
    if (options.failFast && result.status !== "PASS") break;
  }

  await runStepsBestEffort(config.afterAll, base, warnings, "afterAll");

  return buildRunResult(results, warnings, options.seed);
}
