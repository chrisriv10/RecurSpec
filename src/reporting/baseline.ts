import { readFile } from "node:fs/promises";
import path from "node:path";
import { toConfigError } from "../config/loader.js";
import type { BaselineDiff, CaseStatus, RunResult } from "../types/result.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function loadBaselineReport(filePath: string): Promise<RunResult> {
  const resolved = path.resolve(filePath);
  let raw: string;
  try {
    raw = await readFile(resolved, "utf8");
  } catch {
    throw toConfigError(
      "Could not read baseline report " + filePath + ".",
      "Pass a valid JSON report produced by `recurspec test --format json`.",
      filePath
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw toConfigError(
      "Could not parse baseline report " + filePath + " as JSON: " + String((err as Error).message),
      "Pass a valid JSON report produced by `recurspec test --format json`.",
      filePath
    );
  }
  if (!isRecord(parsed) || parsed["version"] !== 1 || !Array.isArray(parsed["cases"])) {
    throw toConfigError(
      "Invalid baseline report format in " + filePath + ": expected { version: 1, cases: [...] }.",
      "Generate a baseline using `recurspec test --format json > baseline.json`.",
      filePath
    );
  }
  for (const [idx, entry] of parsed["cases"].entries()) {
    if (!isRecord(entry) || typeof entry["name"] !== "string" || typeof entry["status"] !== "string") {
      throw toConfigError(
        "Invalid baseline report entry at cases[" + idx + "] in " + filePath + ": expected string name and status.",
        "Generate a baseline using `recurspec test --format json > baseline.json`.",
        filePath
      );
    }
  }
  return parsed as unknown as RunResult;
}

export function diffAgainstBaseline(
  current: RunResult,
  baseline: RunResult,
  baselinePath: string
): BaselineDiff {
  const baselineByName = new Map<string, CaseStatus>();
  for (const c of baseline.cases) {
    baselineByName.set(c.name, c.status);
  }
  const currentNames = new Set<string>();
  const regressions: BaselineDiff["regressions"] = [];
  const resolved: BaselineDiff["resolved"] = [];
  const unchangedFailures: BaselineDiff["unchangedFailures"] = [];
  const newCases: BaselineDiff["newCases"] = [];
  const removedCases: BaselineDiff["removedCases"] = [];

  for (const c of current.cases) {
    currentNames.add(c.name);
    const prev = baselineByName.get(c.name);
    if (prev === undefined) {
      newCases.push({
        name: c.name,
        currentStatus: c.status,
        ...(c.knownBroken ? { knownBroken: true } : {})
      });
      continue;
    }
    if (prev === "PASS" && c.status !== "PASS") {
      regressions.push({
        name: c.name,
        previousStatus: prev,
        currentStatus: c.status,
        ...(c.knownBroken ? { knownBroken: true } : {})
      });
    } else if (prev !== "PASS" && c.status === "PASS") {
      resolved.push({ name: c.name, previousStatus: prev, currentStatus: c.status });
    } else if (prev !== "PASS" && c.status !== "PASS") {
      unchangedFailures.push({
        name: c.name,
        previousStatus: prev,
        currentStatus: c.status,
        ...(c.knownBroken ? { knownBroken: true } : {})
      });
    }
  }

  for (const c of baseline.cases) {
    if (!currentNames.has(c.name)) {
      removedCases.push({ name: c.name, previousStatus: c.status });
    }
  }

  return {
    baselinePath,
    regressions,
    resolved,
    unchangedFailures,
    newCases,
    removedCases
  };
}

export function hasActionableRegression(diff: BaselineDiff): boolean {
  const regressed = diff.regressions.some((r) => !r.knownBroken);
  const newFailure = diff.newCases.some((n) => n.currentStatus !== "PASS" && !n.knownBroken);
  return regressed || newFailure;
}

export function renderBaselineTerminal(diff: BaselineDiff): string {
  const lines: string[] = [];
  lines.push("Baseline comparison (" + diff.baselinePath + "):");
  lines.push(
    "  " +
      diff.regressions.length +
      " regression(s), " +
      diff.resolved.length +
      " resolved, " +
      diff.unchangedFailures.length +
      " unchanged failure(s)"
  );
  for (const r of diff.regressions) {
    lines.push("  regression: " + r.name + " (" + r.previousStatus + " -> " + r.currentStatus + (r.knownBroken ? ", knownBroken" : "") + ")");
  }
  for (const r of diff.resolved) {
    lines.push("  resolved: " + r.name + " (" + r.previousStatus + " -> " + r.currentStatus + ")");
  }
  for (const n of diff.newCases) {
    if (n.currentStatus !== "PASS") {
      lines.push("  new failure: " + n.name + " (" + n.currentStatus + (n.knownBroken ? ", knownBroken" : "") + ")");
    }
  }
  return lines.join("\n");
}

export function renderBaselineMarkdown(diff: BaselineDiff): string {
  const esc = (s: string): string => s.replace(/\|/g, "\\|").replace(/`/g, "'").replace(/\r?\n/g, " ");
  const lines: string[] = [];
  lines.push("### Baseline Comparison");
  lines.push("");
  lines.push(
    diff.regressions.length +
      " regression(s), " +
      diff.resolved.length +
      " resolved, " +
      diff.unchangedFailures.length +
      " unchanged failure(s), " +
      diff.newCases.length +
      " new case(s), " +
      diff.removedCases.length +
      " removed case(s)."
  );
  if (diff.regressions.length > 0) {
    lines.push("");
    for (const r of diff.regressions) {
      lines.push(
        "- Regression: `" +
          esc(r.name) +
          "` (" +
          r.previousStatus +
          " → " +
          r.currentStatus +
          (r.knownBroken ? ", knownBroken" : "") +
          ")"
      );
    }
  }
  if (diff.resolved.length > 0) {
    lines.push("");
    for (const r of diff.resolved) {
      lines.push("- Resolved: `" + esc(r.name) + "` (" + r.previousStatus + " → " + r.currentStatus + ")");
    }
  }
  const newFailures = diff.newCases.filter((n) => n.currentStatus !== "PASS");
  if (newFailures.length > 0) {
    lines.push("");
    for (const n of newFailures) {
      lines.push("- New failure: `" + esc(n.name) + "` (" + n.currentStatus + (n.knownBroken ? ", knownBroken" : "") + ")");
    }
  }
  return lines.join("\n");
}
