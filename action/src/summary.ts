// Outcome classification and Job Summary composition for the RecurSpec
// GitHub Action. Pure functions: status values and summary text are derived
// from the RecurSpec result object, never by scraping terminal output. Table
// rendering is reused from the existing Markdown reporter so the summary
// cannot drift from product reporting.

import type { RunResult } from "../../src/types/result.js";
import { hasActionableRegression } from "../../src/reporting/baseline.js";
import { renderMarkdown } from "../../src/reporting/markdown.js";

// Safely below GitHub's 1 MiB (1,048,576 byte) Job Summary limit.
export const MAX_JOB_SUMMARY_BYTES = 950 * 1024;
const TRUNCATION_NOTICE = "\n\n> _Summary truncated to stay under GitHub's 1 MiB Job Summary limit._\n";

export function truncateSummaryBytes(markdown: string, maxBytes: number = MAX_JOB_SUMMARY_BYTES): string {
  if (Buffer.byteLength(markdown, "utf8") <= maxBytes) return markdown;
  const noticeBytes = Buffer.byteLength(TRUNCATION_NOTICE, "utf8");
  const budget = Math.max(0, maxBytes - noticeBytes);
  const buf = Buffer.from(markdown, "utf8");
  let end = budget;
  // Walk back off any UTF-8 continuation bytes so we never emit replacement chars.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  let sliced = buf.subarray(0, end).toString("utf8");
  const lastNewline = sliced.lastIndexOf("\n");
  if (lastNewline > sliced.length / 2) {
    sliced = sliced.slice(0, lastNewline);
  }
  return sliced + TRUNCATION_NOTICE;
}

export type ActionStatus = "pass" | "failed" | "error" | "dry-run";

export interface ActionOutcome {
  status: ActionStatus;
  total: number;
  passed: number;
  failed: number;
  // Non-null when the Action step must fail. Kept separate from the summary
  // so callers set failure state only after summary and outputs are written.
  failMessage: string | null;
}

// A real execution always carries its counts. failed > 0 fails the step but
// the message stays at the suite level; per-case evidence lives in the logs
// and the summary table.
export interface OutcomeOptions {
  failOnRegression?: boolean;
  minRecoveryRate?: number;
}

export function decideOutcome(result: RunResult, options: OutcomeOptions = {}): ActionOutcome {
  const total = result.summary.total;
  const passed = result.summary.passed;
  const failed = result.summary.failed;
  const actionableFailed = failed - result.summary.knownBrokenFailed;
  const rateFailed =
    options.minRecoveryRate !== undefined &&
    result.summary.recoveryRate !== null &&
    result.summary.recoveryRate < options.minRecoveryRate;
  const regressed =
    Boolean(options.failOnRegression && result.baseline && hasActionableRegression(result.baseline));
  const shouldFail = options.failOnRegression && result.baseline ? regressed || rateFailed : actionableFailed > 0 || rateFailed;

  if (shouldFail) {
    const reasons: string[] = [];
    if (options.failOnRegression && result.baseline && regressed) {
      reasons.push("Regressions detected relative to baseline.");
    } else if (actionableFailed > 0) {
      reasons.push(actionableFailed + " of " + total + " recovery contracts failed.");
    }
    if (rateFailed && options.minRecoveryRate !== undefined && result.summary.recoveryRate !== null) {
      reasons.push(
        "Recovery rate " +
          result.summary.recoveryRate.toFixed(1) +
          "% is below minimum " +
          options.minRecoveryRate +
          "%."
      );
    }
    return {
      status: "failed",
      total,
      passed,
      failed,
      failMessage: reasons.join(" ")
    };
  }
  return { status: "pass", total, passed, failed, failMessage: null };
}

// Configuration and usage errors never produce a RunResult. They still fail
// the step, with zero counts that honestly report that nothing executed.
export function errorOutcome(): ActionOutcome {
  return { status: "error", total: 0, passed: 0, failed: 0, failMessage: null };
}

// Dry runs execute nothing, so they report no pass or fail counts. The total
// is the number of planned cases, which is factual plan data, not a result.
export function dryRunOutcome(planCount: number): ActionOutcome {
  return { status: "dry-run", total: planCount, passed: 0, failed: 0, failMessage: null };
}

// Concise summary: counts plus the existing Markdown report table. Case
// names, commands, and diagnostics pass through the reporter's cell escaping
// (pipes, backticks, newlines), so hostile text cannot break the table or
// inject content outside it.
export function composeSummary(result: RunResult, outcome: ActionOutcome): string {
  const lines: string[] = [];
  lines.push("# RecurSpec");
  lines.push("");
  const counts: string[] = [
    outcome.passed + " passed, " + outcome.failed + " failed, " + outcome.total + " total."
  ];
  if (result.summary.knownBrokenFailed > 0) {
    counts.push(result.summary.knownBrokenFailed + " known-broken failure(s) (non-blocking).");
  }
  if (result.summary.unexpectedPasses > 0) {
    counts.push(result.summary.unexpectedPasses + " unexpected pass(es) (marked knownBroken).");
  }
  lines.push(counts.join(" "));
  lines.push("");
  lines.push(renderMarkdown(result).trimEnd());
  lines.push("");
  return truncateSummaryBytes(lines.join("\n"));
}

// Minimal summary for configuration and usage errors, which never produce a
// result object. The message is fenced so multi-line diagnostics cannot
// break the surrounding Markdown.
export function composeErrorSummary(message: string): string {
  const lines: string[] = [];
  lines.push("# RecurSpec");
  lines.push("");
  lines.push("Configuration error: no contracts were executed.");
  lines.push("");
  lines.push("```text");
  lines.push(message.replace(/```/g, "'''").trimEnd().slice(0, 4000));
  lines.push("```");
  lines.push("");
  return truncateSummaryBytes(lines.join("\n"));
}

// Dry-run summary embeds the CLI's own plan rendering verbatim, so Action
// and CLI dry-run output cannot drift. Triple backticks in plan content are
// neutralized so the fence cannot be broken out of.
export function composePlanSummary(planCount: number, renderedPlan: string): string {
  const lines: string[] = [];
  lines.push("# RecurSpec (dry run)");
  lines.push("");
  lines.push(planCount + " planned cases. Nothing was executed.");
  lines.push("");
  lines.push("```text");
  lines.push(renderedPlan.replace(/```/g, "'''").trimEnd());
  lines.push("```");
  lines.push("");
  return truncateSummaryBytes(lines.join("\n"));
}
