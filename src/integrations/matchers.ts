import { runRecurSpec, type RunOptions } from "../index.js";
import type { BackendSpec, RecoveryCompletion } from "../types/config.js";
import type { CaseResult, CaseStatus, RunResult } from "../types/result.js";
import { maskSecrets } from "../util/secrets.js";

export type MatcherTarget = string | RunOptions | RunResult | CaseResult;

export interface RecoveryMatcherOptions {
  cwd?: string;
  configPath?: string;
  case?: string;
  cases?: string[];
  tags?: string[];
  seed?: number;
  verbose?: boolean;
  backend?: BackendSpec;
  maxHops?: number;
  expectedCompletion?: RecoveryCompletion;
  secrets?: string[];
  env?: Record<string, string>;
}

export interface BlockRecoveryMatcherOptions extends RecoveryMatcherOptions {
  reason?: string | RegExp;
}

export interface MatcherResult {
  pass: boolean;
  message: () => string;
}

function isCaseResult(target: unknown): target is CaseResult {
  return (
    typeof target === "object" &&
    target !== null &&
    "status" in target &&
    typeof (target as { status?: unknown }).status === "string" &&
    "recoverySteps" in target &&
    Array.isArray((target as { recoverySteps?: unknown }).recoverySteps)
  );
}

function isRunResult(target: unknown): target is RunResult {
  return (
    typeof target === "object" &&
    target !== null &&
    "version" in target &&
    (target as { version?: unknown }).version === 1 &&
    "summary" in target &&
    "cases" in target &&
    Array.isArray((target as { cases?: unknown }).cases)
  );
}

function redactMessage(text: string, options?: RecoveryMatcherOptions): string {
  const secrets = options?.secrets ?? [];
  if (secrets.length === 0) return text;
  const env = (options?.env ?? process.env) as Record<string, string>;
  return maskSecrets(text, secrets, env);
}

function buildFilterCases(base: string[] | undefined, options?: RecoveryMatcherOptions): string[] | undefined {
  const out = [...(base ?? []), ...(options?.cases ?? [])];
  if (options?.case !== undefined) out.push(options.case);
  return out.length > 0 ? [...new Set(out)] : undefined;
}

function formatChain(c: CaseResult): string {
  const parts = [c.originalCommand];
  for (const step of c.recoverySteps) {
    parts.push([step.command, ...step.args].join(" "));
  }
  if (c.verifyOk && c.status === "PASS" && c.completion.mode === "retry") {
    parts.push(c.originalCommand);
  }
  return parts.join(" -> ");
}

function formatCaseDetail(c: CaseResult, extras: string[] = []): string {
  const lines = [
    `  case: ${c.name}`,
    `  status: ${c.status} (completion: ${c.completion.mode}, hops: ${c.hops})`,
    `  chain: ${formatChain(c)}`
  ];
  for (const extra of extras) lines.push(`  ${extra}`);
  if (c.decision?.ambiguity_reason) {
    lines.push(`  ambiguity_reason: ${c.decision.ambiguity_reason}`);
  } else if (c.status === "AMBIGUOUS_RECOVERY" && c.decision?.evidence) {
    lines.push(`  evidence: ${c.decision.evidence}`);
  }
  if (c.blockedReason) {
    lines.push(`  blockedReason: ${c.blockedReason}`);
  }
  if (c.unboundPlaceholders && c.unboundPlaceholders.length > 0) {
    lines.push(`  unboundPlaceholders: ${c.unboundPlaceholders.join(", ")}`);
  }
  if (c.failureDetail) {
    lines.push(`  failureDetail: ${c.failureDetail}`);
  }
  if (c.error) {
    lines.push(`  error: ${c.error}`);
  }
  return lines.join("\n");
}

async function resolveCases(target: MatcherTarget, options?: RecoveryMatcherOptions): Promise<CaseResult[]> {
  if (isCaseResult(target)) {
    return [target];
  }
  if (isRunResult(target)) {
    const filter = buildFilterCases(undefined, options);
    if (!filter) return target.cases;
    const wanted = new Set(filter);
    return target.cases.filter((c) => wanted.has(c.name));
  }
  const runOptions: RunOptions =
    typeof target === "string"
      ? {
          configPath: target,
          cwd: options?.cwd,
          filterCases: buildFilterCases(undefined, options),
          filterTags: options?.tags,
          seed: options?.seed,
          verbose: options?.verbose,
          backend: options?.backend
        }
      : {
          ...target,
          cwd: options?.cwd ?? target.cwd,
          configPath: options?.configPath ?? target.configPath,
          filterCases: buildFilterCases(target.filterCases, options),
          filterTags: options?.tags ?? target.filterTags,
          seed: options?.seed ?? target.seed,
          verbose: options?.verbose ?? target.verbose,
          backend: options?.backend ?? target.backend
        };
  try {
    const result = await runRecurSpec(runOptions);
    return result.cases;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(redactMessage(message, options));
  }
}

export async function evaluateRecover(
  target: MatcherTarget,
  options?: RecoveryMatcherOptions
): Promise<MatcherResult> {
  const cases = await resolveCases(target, options);
  if (cases.length === 0) {
    return {
      pass: false,
      message: () => redactMessage("Expected RecurSpec recovery to pass, but no cases were executed or matched.", options)
    };
  }

  const failures: Array<{ c: CaseResult; reasons: string[] }> = [];
  for (const c of cases) {
    const reasons: string[] = [];
    if (c.status !== "PASS") {
      reasons.push(`expected: PASS, received: ${c.status}`);
    }
    if (options?.maxHops !== undefined && c.hops > options.maxHops) {
      reasons.push(`expected hops <= ${options.maxHops}, received: ${c.hops}`);
    }
    if (options?.expectedCompletion !== undefined && c.completion.mode !== options.expectedCompletion) {
      reasons.push(`expected completion: ${options.expectedCompletion}, received: ${c.completion.mode}`);
    }
    if (reasons.length > 0) failures.push({ c, reasons });
  }

  if (failures.length === 0) {
    const details = cases.map((c) => formatCaseDetail(c)).join("\n\n");
    return {
      pass: true,
      message: () => redactMessage(`Expected RecurSpec case(s) NOT to recover, but all passed:\n\n${details}`, options)
    };
  }

  const details = failures.map(({ c, reasons }) => formatCaseDetail(c, reasons)).join("\n\n");
  return {
    pass: false,
    message: () =>
      redactMessage(
        `Expected RecurSpec case(s) to recover (${failures.length} of ${cases.length} failed):\n\n${details}`,
        options
      )
  };
}

export async function evaluateBlockRecovery(
  target: MatcherTarget,
  options?: BlockRecoveryMatcherOptions
): Promise<MatcherResult> {
  const cases = await resolveCases(target, options);
  if (cases.length === 0) {
    return {
      pass: false,
      message: () =>
        redactMessage("Expected RecurSpec recovery to be blocked, but no cases were executed or matched.", options)
    };
  }

  const failures: Array<{ c: CaseResult; reasons: string[] }> = [];
  for (const c of cases) {
    const reasons: string[] = [];
    if (c.status !== "BLOCKED_RECOVERY") {
      reasons.push(`expected: BLOCKED_RECOVERY, received: ${c.status}`);
    }
    if (options?.reason !== undefined) {
      const blockedReason = c.blockedReason ?? "";
      const matched =
        options.reason instanceof RegExp
          ? options.reason.test(blockedReason)
          : blockedReason.includes(options.reason);
      if (!matched) {
        reasons.push(`expected blockedReason to match ${String(options.reason)}`);
      }
    }
    if (reasons.length > 0) failures.push({ c, reasons });
  }

  if (failures.length === 0) {
    const details = cases.map((c) => formatCaseDetail(c)).join("\n\n");
    return {
      pass: true,
      message: () =>
        redactMessage(`Expected RecurSpec case(s) NOT to be blocked, but all returned BLOCKED_RECOVERY:\n\n${details}`, options)
    };
  }

  const details = failures.map(({ c, reasons }) => formatCaseDetail(c, reasons)).join("\n\n");
  return {
    pass: false,
    message: () =>
      redactMessage(
        `Expected RecurSpec case(s) to be blocked (${failures.length} of ${cases.length} failed):\n\n${details}`,
        options
      )
  };
}

export async function evaluateRecoveryStatus(
  target: MatcherTarget,
  expectedStatus: CaseStatus,
  options?: RecoveryMatcherOptions
): Promise<MatcherResult> {
  const cases = await resolveCases(target, options);
  if (cases.length === 0) {
    return {
      pass: false,
      message: () =>
        redactMessage(
          `Expected RecurSpec status ${expectedStatus}, but no cases were executed or matched.`,
          options
        )
    };
  }

  const failures: Array<{ c: CaseResult; reasons: string[] }> = [];
  for (const c of cases) {
    const reasons: string[] = [];
    if (c.status !== expectedStatus) {
      reasons.push(`expected: ${expectedStatus}, received: ${c.status}`);
    }
    if (options?.maxHops !== undefined && c.hops > options.maxHops) {
      reasons.push(`expected hops <= ${options.maxHops}, received: ${c.hops}`);
    }
    if (options?.expectedCompletion !== undefined && c.completion.mode !== options.expectedCompletion) {
      reasons.push(`expected completion: ${options.expectedCompletion}, received: ${c.completion.mode}`);
    }
    if (reasons.length > 0) failures.push({ c, reasons });
  }

  if (failures.length === 0) {
    const details = cases.map((c) => formatCaseDetail(c)).join("\n\n");
    return {
      pass: true,
      message: () =>
        redactMessage(
          `Expected RecurSpec case(s) NOT to have status ${expectedStatus}, but all matched:\n\n${details}`,
          options
        )
    };
  }

  const details = failures.map(({ c, reasons }) => formatCaseDetail(c, reasons)).join("\n\n");
  return {
    pass: false,
    message: () =>
      redactMessage(
        `Expected RecurSpec case(s) to have status ${expectedStatus} (${failures.length} of ${cases.length} failed):\n\n${details}`,
        options
      )
  };
}

export const recurSpecMatchers = {
  async toRecover(received: MatcherTarget, options?: RecoveryMatcherOptions): Promise<MatcherResult> {
    return evaluateRecover(received, options);
  },
  async toBlockRecovery(received: MatcherTarget, options?: BlockRecoveryMatcherOptions): Promise<MatcherResult> {
    return evaluateBlockRecovery(received, options);
  },
  async toHaveRecoveryStatus(
    received: MatcherTarget,
    expectedStatus: CaseStatus,
    options?: RecoveryMatcherOptions
  ): Promise<MatcherResult> {
    return evaluateRecoveryStatus(received, expectedStatus, options);
  }
};
