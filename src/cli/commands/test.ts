import { runRecurSpec, selectCases } from "../../index.js";
import { toConfigError } from "../../config/loader.js";
import { resolveBackendConfig } from "../../runner/backend.js";
import { buildPlans, renderPlanJson, renderPlanTerminal } from "../../planning/plan.js";
import { renderTerminal } from "../../reporting/terminal.js";
import { renderJson } from "../../reporting/json-reporter.js";
import { renderJUnit } from "../../reporting/junit.js";
import { renderMarkdown } from "../../reporting/markdown.js";
import { diffAgainstBaseline, hasActionableRegression, loadBaselineReport } from "../../reporting/baseline.js";
import type { BackendLimits, BackendRuntime, BackendSpec } from "../../types/config.js";
import { version as packageVersion } from "../version.js";

export interface TestCommandOptions {
  config?: string;
  cases?: string[];
  tags?: string[];
  format?: string;
  verbose?: boolean;
  failFast?: boolean;
  seed?: string | number;
  dryRun?: boolean;
  debug?: boolean;
  backend?: string;
  image?: string;
  cpus?: string;
  memory?: string;
  pids?: string;
  baseline?: string;
  failOnRegression?: boolean;
  minRecoveryRate?: string | number;
}

function parseSeed(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === "number" ? String(value) : value.trim();
  const parsed = Number(raw);
  if (raw.length === 0 || !Number.isFinite(parsed)) {
    throw toConfigError("Invalid --seed value " + JSON.stringify(raw) + ": expected a finite number.");
  }
  return parsed;
}

function parseMinRecoveryRate(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (raw.length === 0) {
    throw toConfigError("Invalid --min-recovery-rate value: expected a number between 0 and 100.");
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw toConfigError(
      "Invalid --min-recovery-rate value " + JSON.stringify(value) + ": expected a number between 0 and 100."
    );
  }
  return parsed;
}

function buildBackendOverride(options: TestCommandOptions): BackendSpec | undefined {
  if (
    options.backend === undefined &&
    options.image === undefined &&
    options.cpus === undefined &&
    options.memory === undefined &&
    options.pids === undefined
  ) {
    return undefined;
  }
  const limits: BackendLimits = {};
  if (options.cpus !== undefined) limits.cpus = options.cpus;
  if (options.memory !== undefined) limits.memory = options.memory;
  if (options.pids !== undefined) {
    if (!/^\d+$/.test(options.pids.trim())) {
      throw toConfigError("Invalid --pids value " + JSON.stringify(options.pids) + ": expected a positive integer.");
    }
    limits.pids = Number(options.pids.trim());
  }
  const override: BackendSpec = {};
  if (options.backend !== undefined) override.runtime = options.backend as BackendRuntime;
  if (options.image !== undefined) override.image = options.image;
  if (Object.keys(limits).length > 0) override.limits = limits;
  return override;
}

function exitCodeFor(format: string, failed: boolean): number {
  void format;
  return failed ? 1 : 0;
}

export async function testCommand(cwd: string, options: TestCommandOptions): Promise<number> {
  const format = options.format ?? "human";
  if (!["human", "json", "junit", "markdown"].includes(format)) {
    process.stderr.write("Unknown format " + JSON.stringify(format) + ". Expected human, json, junit, or markdown.\n");
    return 2;
  }
  if (options.debug) process.env["DEBUG"] = "recurspec";

  let result;
  let minRecoveryRate: number | undefined;
  try {
    const seed = parseSeed(options.seed);
    if (options.dryRun) return dryRunCommand(cwd, options, format);

    minRecoveryRate = parseMinRecoveryRate(options.minRecoveryRate);
    if (options.failOnRegression && !options.baseline) {
      throw toConfigError("--fail-on-regression requires --baseline <file>.");
    }
    const baselineReport = options.baseline ? await loadBaselineReport(options.baseline) : undefined;
    const backendOverride = buildBackendOverride(options);
    result = await runRecurSpec({
      cwd,
      configPath: options.config,
      filterCases: options.cases,
      filterTags: options.tags,
      failFast: options.failFast,
      seed,
      verbose: options.verbose,
      backend: backendOverride
    });
    if (baselineReport && options.baseline) {
      result.baseline = diffAgainstBaseline(result, baselineReport, options.baseline);
    }
  } catch (err) {
    const message = String((err as Error).message);
    if (format === "json") {
      process.stdout.write(JSON.stringify({ version: 1, error: message }, null, 2) + "\n");
    } else {
      process.stderr.write(message + "\n");
    }
    return 2;
  }

  const failedByRate =
    minRecoveryRate !== undefined &&
    result.summary.recoveryRate !== null &&
    result.summary.recoveryRate < minRecoveryRate;
  if (failedByRate && minRecoveryRate !== undefined && result.summary.recoveryRate !== null) {
    const rateMsg =
      "Recovery rate " +
      result.summary.recoveryRate.toFixed(1) +
      "% is below --min-recovery-rate " +
      minRecoveryRate +
      "%.";
    result.warnings.push(rateMsg);
    if (format !== "json") {
      process.stderr.write(rateMsg + "\n");
    }
  }

  if (format === "json") {
    process.stdout.write(renderJson(result));
  } else if (format === "junit") {
    process.stdout.write(renderJUnit(result));
  } else if (format === "markdown") {
    process.stdout.write(renderMarkdown(result));
  } else {
    process.stdout.write(renderTerminal(result, { verbose: options.verbose, version: packageVersion }) + "\n");
  }

  const actionableFailed = result.summary.failed - result.summary.knownBrokenFailed;
  const failed = options.failOnRegression && result.baseline
    ? hasActionableRegression(result.baseline) || failedByRate
    : actionableFailed > 0 || failedByRate;
  return exitCodeFor(format, failed);
}

async function dryRunCommand(cwd: string, options: TestCommandOptions, format: string): Promise<number> {
  if (format !== "human" && format !== "json") {
    process.stderr.write("Dry run supports only human and json formats, not " + JSON.stringify(format) + ".\n");
    return 2;
  }
  let selection;
  let plans;
  try {
    const backendOverride = buildBackendOverride(options);
    selection = await selectCases(cwd, {
      configPath: options.config,
      filterCases: options.cases,
      filterTags: options.tags
    });
    resolveBackendConfig(selection.config, backendOverride);
    plans = buildPlans(selection.config, selection.cases, backendOverride);
  } catch (err) {
    process.stderr.write(String((err as Error).message) + "\n");
    return 2;
  }
  if (format === "json") {
    process.stdout.write(renderPlanJson(plans));
  } else {
    process.stdout.write(renderPlanTerminal(plans) + "Dry run: nothing was executed.\n");
  }
  return 0;
}
