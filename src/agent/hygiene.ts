import { containsAnsi, evaluateCopyPasteSafe } from "../recovery/chrome.js";
import { extractFromStreams } from "../recovery/extractor.js";
import { extractWithCustomPattern } from "../recovery/placeholders.js";
import type { BackendRunOptions, ExecutionBackend } from "../runner/backend.js";
import type { RecoveryCase } from "../types/config.js";
import type { ExecutedCommand, ExtractedAdvice, VerificationDetail } from "../types/result.js";

export function extractAdviceForCase(kase: RecoveryCase, stdout: string, stderr: string): ExtractedAdvice[] {
  if (kase.recovery?.extract?.pattern) {
    return extractWithCustomPattern(stdout, stderr, {
      pattern: kase.recovery.extract.pattern,
      group: kase.recovery.extract.group
    });
  }
  return extractFromStreams(stdout, stderr, {
    mode: kase.recovery?.extract?.mode ?? "command"
  });
}

export async function runAgentHygieneChecks(
  kase: RecoveryCase,
  initialFailure: ExecutedCommand,
  backend: ExecutionBackend,
  base: BackendRunOptions
): Promise<VerificationDetail[]> {
  const hygiene = kase.hygiene;
  if (!hygiene) return [];

  const details: VerificationDetail[] = [];

  if (hygiene.stderrOnlyErrors) {
    const stdoutEmpty = initialFailure.stdout.trim() === "";
    const stderrPresent = initialFailure.stderr.trim().length > 0;
    const ok = stdoutEmpty && stderrPresent;
    details.push({
      ok,
      kind: "hygiene.stderrOnlyErrors",
      message: ok
        ? "Error output was written exclusively to stderr."
        : !stdoutEmpty
          ? "Expected stdout to be empty on failure, but stdout contained output."
          : "Expected error output on stderr on failure, but stderr was empty."
    });
  }

  if (hygiene.noColorClean) {
    try {
      const res = await backend.runStep(kase.run, {
        ...base,
        env: { ...(base.env ?? {}), NO_COLOR: "1" }
      });
      const dirty = containsAnsi(res.stdout) || containsAnsi(res.stderr);
      details.push({
        ok: !dirty,
        kind: "hygiene.noColorClean",
        message: !dirty
          ? "Output remained free of ANSI escape sequences under NO_COLOR=1."
          : "Output still contained ANSI escape sequences when NO_COLOR=1 was set."
      });
    } catch (err) {
      details.push({
        ok: false,
        kind: "hygiene.noColorClean",
        message: "NO_COLOR=1 check failed to execute: " + String((err as Error).message)
      });
    }
  }

  if (hygiene.closedStdinFailFast) {
    const probeTimeoutMs = Math.min(base.defaultTimeoutMs, 5000);
    try {
      const res = await backend.runStep(kase.run, {
        ...base,
        defaultTimeoutMs: probeTimeoutMs,
        stdinLines: undefined,
        closeStdin: true
      });
      if (res.timedOut) {
        details.push({
          ok: false,
          kind: "hygiene.closedStdinFailFast",
          message: "Command hung until timeout (" + probeTimeoutMs + "ms) when stdin was closed."
        });
      } else if (res.exitCode === null || res.exitCode === 0) {
        details.push({
          ok: false,
          kind: "hygiene.closedStdinFailFast",
          message:
            "Expected a prompt non-zero exit code when stdin was closed, got " + String(res.exitCode) + "."
        });
      } else {
        details.push({
          ok: true,
          kind: "hygiene.closedStdinFailFast",
          message: "Command exited promptly with code " + res.exitCode + " when stdin was closed."
        });
      }
    } catch (err) {
      details.push({
        ok: false,
        kind: "hygiene.closedStdinFailFast",
        message: "Closed-stdin check failed to execute: " + String((err as Error).message)
      });
    }
  }

  if (hygiene.copyPasteSafe) {
    const columns = hygiene.columns ?? 80;
    try {
      const res = await backend.runStep(kase.run, {
        ...base,
        env: { ...(base.env ?? {}), COLUMNS: String(columns) }
      });
      const advice = extractAdviceForCase(kase, res.stdout, res.stderr);
      const errEval = evaluateCopyPasteSafe(
        res.stderr,
        advice.filter((item) => item.source === "stderr"),
        columns
      );
      const outEval = evaluateCopyPasteSafe(
        res.stdout,
        advice.filter((item) => item.source === "stdout"),
        columns
      );
      const issues = [...errEval.issues, ...outEval.issues];
      details.push({
        ok: issues.length === 0,
        kind: "hygiene.copyPasteSafe",
        message:
          issues.length === 0
            ? "Suggested recovery commands remained copy-paste safe at COLUMNS=" + columns + "."
            : "Copy-paste check failed at COLUMNS=" + columns + ": " + issues.join(" ")
      });
    } catch (err) {
      details.push({
        ok: false,
        kind: "hygiene.copyPasteSafe",
        message: "copyPasteSafe check failed to execute: " + String((err as Error).message)
      });
    }
  }

  return details;
}
