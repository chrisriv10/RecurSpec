import { extractFromStreams } from "./extractor.js";
import { extractWithCustomPattern } from "./placeholders.js";
import { rankCandidates, selectCandidate } from "./ranking.js";
import { splitShellWords } from "../util/shlex.js";
import type { RecoveryCase, StructuredErrorSpec } from "../types/config.js";
import type { ExecutedCommand, ExtractedAdvice } from "../types/result.js";
import type { StepSpec } from "../types/config.js";

export type RecoveryPlan =
  | { kind: "steps"; steps: StepSpec[] }
  | { kind: "candidate"; candidate: ExtractedAdvice; all: ExtractedAdvice[] }
  | { kind: "sequence"; candidates: ExtractedAdvice[]; evidence: string; all: ExtractedAdvice[] }
  | { kind: "none"; all: ExtractedAdvice[] }
  | { kind: "ambiguous"; candidates: ExtractedAdvice[]; evidence?: string; ambiguityReason?: string };

export interface PlanOptions {
  originalCommand: string;
}

export function deriveRecoveryPlan(
  kase: RecoveryCase,
  failure: ExecutedCommand,
  options: PlanOptions
): RecoveryPlan {
  const recovery = kase.recovery ?? {};

  if (recovery.steps && recovery.steps.length > 0) {
    return { kind: "steps", steps: recovery.steps };
  }

  if (recovery.source === "structured" || recovery.format === "json") {
    const structured = parseStructuredContract(failure.stdout, failure.stderr, recovery.structured).advice;
    if (structured.length > 0) {
      const ranked = rankCandidates(structured, {
        prefer: recovery.prefer ?? ["stderr", "stdout"],
        originalCommand: options.originalCommand
      });
      const selected = selectCandidate(ranked, { prefer: recovery.prefer });
      if (selected.kind === "single") return { kind: "candidate", candidate: selected.candidate, all: ranked };
      if (selected.kind === "sequence") {
        return { kind: "sequence", candidates: selected.candidates, evidence: selected.evidence, all: ranked };
      }
      if (selected.kind === "ambiguous") {
        return {
          kind: "ambiguous",
          candidates: selected.candidates,
          evidence: selected.evidence,
          ambiguityReason: selected.ambiguityReason
        };
      }
      return { kind: "none", all: [] };
    }
    return { kind: "none", all: [] };
  }

  const extracted = recovery.extract?.pattern
    ? extractWithCustomPattern(failure.stdout, failure.stderr, {
        pattern: recovery.extract.pattern,
        group: recovery.extract.group
      })
    : extractFromStreams(failure.stdout, failure.stderr, {
        mode: recovery.extract?.mode ?? "command"
      });
  const ranked = rankCandidates(extracted, {
    prefer: recovery.prefer ?? ["stderr", "stdout"],
    originalCommand: options.originalCommand
  });
  const selected = selectCandidate(ranked, { prefer: recovery.prefer });
  if (selected.kind === "single") return { kind: "candidate", candidate: selected.candidate, all: ranked };
  if (selected.kind === "sequence") {
    return { kind: "sequence", candidates: selected.candidates, evidence: selected.evidence, all: ranked };
  }
  if (selected.kind === "ambiguous") {
    return {
      kind: "ambiguous",
      candidates: selected.candidates,
      evidence: selected.evidence,
      ambiguityReason: selected.ambiguityReason
    };
  }
  return { kind: "none", all: ranked };
}

export interface StructuredContractResult {
  advice: ExtractedAdvice[];
  stream: "stderr" | "stdout" | null;
  retryable?: boolean;
  userActionRequired?: boolean;
  userActionReason?: string;
  stdoutCleanOk?: boolean;
  stdoutCleanMessage?: string;
}

function readJsonField(obj: unknown, fieldPath: string): unknown {
  let current: unknown = obj;
  for (const segment of fieldPath.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function readFirstField(obj: unknown, candidates: string[]): unknown {
  for (const path of candidates) {
    const val = readJsonField(obj, path);
    if (val !== undefined) return val;
  }
  return undefined;
}

function toAdviceEntries(rawCommands: unknown, source: "stderr" | "stdout", ordered: boolean): ExtractedAdvice[] {
  const list = Array.isArray(rawCommands) ? rawCommands : [rawCommands];
  const entries: ExtractedAdvice[] = [];
  list.forEach((entry: unknown, idx: number) => {
    if (typeof entry === "string") {
      const words = splitShellWords(entry.trim());
      if (words && words.length > 0 && typeof words[0] === "string") {
        const [cmd, ...args] = words as [string, ...string[]];
        entries.push({
          command: cmd,
          args,
          raw: entry.trim(),
          source,
          line: 1 + idx,
          confidence: 1,
          pattern: "structured-json"
        });
      }
    } else if (Array.isArray(entry) && entry.length > 0 && typeof entry[0] === "string") {
      const parts = entry.map(String);
      const cmd = parts[0] as string;
      const args = parts.slice(1);
      entries.push({
        command: cmd,
        args,
        raw: cmd + " " + args.join(" "),
        source,
        line: 1 + idx,
        confidence: 1,
        pattern: "structured-json"
      });
    } else if (typeof entry === "object" && entry !== null) {
      const obj = entry as { command?: unknown; args?: unknown };
      if (typeof obj.command === "string") {
        const args = Array.isArray(obj.args) ? obj.args.map(String) : [];
        entries.push({
          command: obj.command,
          args,
          raw: obj.command + " " + args.join(" "),
          source,
          line: 1 + idx,
          confidence: 1,
          pattern: "structured-json"
        });
      }
    }
  });
  if (ordered && entries.length > 1) {
    const id = source + "-structured-sequence";
    entries.forEach((entry, index) => {
      entry.group = {
        id,
        relation: "sequence",
        evidence: 'structured recovery.commands declares "sequence": true',
        index,
        size: entries.length
      };
    });
  }
  return entries;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function tryExtractEmbeddedJsonObject(text: string): Record<string, unknown> | null {
  for (const line of text.split(/\r?\n/)) {
    const parsed = tryParseJsonObject(line);
    if (parsed) return parsed;
  }
  return null;
}

export function parseStructuredContract(
  stdout: string,
  stderr: string,
  spec: StructuredErrorSpec = {}
): StructuredContractResult {
  const result: StructuredContractResult = { advice: [], stream: null };
  const nextPaths = spec.nextField
    ? [spec.nextField]
    : ["next", "suggestion", "fix", "recovery.next", "recovery.suggestion", "recovery.fix"];
  const retryablePaths = spec.retryableField
    ? [spec.retryableField]
    : ["retryable", "recovery.retryable"];
  const userActionPaths = spec.userActionRequiredField
    ? [spec.userActionRequiredField]
    : ["userActionRequired", "user_action_required", "recovery.userActionRequired", "recovery.user_action_required"];

  const streams: Array<{ text: string; source: "stderr" | "stdout" }> = [
    { text: stdout, source: "stdout" },
    { text: stderr, source: "stderr" }
  ];

  for (const { text, source } of streams) {
    const strictParsed = tryParseJsonObject(text);
    const parsed = strictParsed ?? (spec.stdoutClean && source === "stdout" ? tryExtractEmbeddedJsonObject(text) : null);
    if (!parsed) continue;
    if (result.stream === null) result.stream = source;

    if (spec.stdoutClean) {
      if (source === "stderr") {
        const clean = stdout.trim() === "";
        result.stdoutCleanOk = clean;
        result.stdoutCleanMessage = clean
          ? "stdout remained empty for stderr JSON error."
          : "Expected stdout to be empty when structured JSON error is emitted on stderr.";
      } else {
        const clean = strictParsed !== null;
        result.stdoutCleanOk = clean;
        result.stdoutCleanMessage = clean
          ? "stdout contained strictly valid JSON."
          : "Expected stdout to contain only valid JSON with no stray prose or banner text.";
      }
    }

    const recovery = readJsonField(parsed, "recovery");
    const hasLegacyCommands =
      typeof recovery === "object" &&
      recovery !== null &&
      Array.isArray((recovery as { commands?: unknown }).commands);

    if (hasLegacyCommands) {
      const ordered = (recovery as { sequence?: unknown }).sequence === true;
      result.advice.push(
        ...toAdviceEntries((recovery as { commands: unknown[] }).commands, source, ordered)
      );
    } else {
      const nextVal = readFirstField(parsed, nextPaths);
      if (nextVal !== undefined) {
        result.advice.push(...toAdviceEntries(nextVal, source, false));
      }
    }

    if (result.retryable === undefined) {
      const retryVal = readFirstField(parsed, retryablePaths);
      if (typeof retryVal === "boolean") result.retryable = retryVal;
    }

    if (result.userActionRequired === undefined) {
      const uarVal = readFirstField(parsed, userActionPaths);
      if (typeof uarVal === "boolean") {
        result.userActionRequired = uarVal;
        if (uarVal) {
          const message = readFirstField(parsed, ["message", "error", "reason", "recovery.reason"]);
          result.userActionReason =
            typeof message === "string" && message.trim().length > 0
              ? message.trim()
              : "Structured error payload requires manual user action (userActionRequired: true).";
        }
      }
    }
  }

  if (spec.stdoutClean && result.stdoutCleanOk === undefined) {
    result.stdoutCleanOk = false;
    result.stdoutCleanMessage = "Expected structured JSON error output to verify stdoutClean, but no JSON payload was found.";
  }

  return result;
}

export function parseStructuredRecovery(stdout: string, stderr: string): ExtractedAdvice[] {
  return parseStructuredContract(stdout, stderr).advice;
}