import type { RunResult, CaseResult } from "../types/result.js";

// Control characters below 0x20 (except tab/LF/CR) are illegal in XML 1.0 and are dropped.
// eslint-disable-next-line no-control-regex -- stripping illegal XML control chars is the point.
const ILLEGAL_XML: RegExp = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

function escapeXml(text: string): string {
  return text.replace(ILLEGAL_XML, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderJUnit(result: RunResult): string {
  const lines: string[] = [];
  lines.push("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
  lines.push(
    "<testsuite name=\"RecurSpec\" tests=\"" + result.summary.total + "\" failures=\"" + result.summary.failed + "\" errors=\"0\" skipped=\"0\">"
  );
  for (const c of result.cases) {
    lines.push("  <testcase classname=\"recurspec\" name=\"" + escapeXml(c.name) + "\" time=\"" + (c.durationMs / 1000).toFixed(3) + "\">");
    if (c.status !== "PASS") {
      lines.push("    <failure message=\"" + escapeXml(c.status + ": " + c.name) + "\">" + escapeXml(failureBody(c)) + "</failure>");
    }
    lines.push("  </testcase>");
  }
  lines.push("</testsuite>");
  return lines.join("\n") + "\n";
}

function recoveryChain(c: CaseResult): string {
  const parts = [c.originalCommand, ...c.recoverySteps.map((step) => [step.command, ...step.args].join(" ").trim())];
  if (c.completion.mode === "retry" && c.verifyOk && c.status === "PASS") parts.push(c.originalCommand);
  return parts.join(" -> ");
}

function failureBody(c: CaseResult): string {
  const parts: string[] = ["Status: " + c.status];
  parts.push("Completion: " + c.completion.mode + " (verified: " + String(c.completion.verified) + ")");
  parts.push("Recovery chain: " + recoveryChain(c));
  if (c.decision) {
    parts.push("Recovery decision: " + c.decision.kind + (c.decision.evidence ? " - " + c.decision.evidence : ""));
    if (c.decision.ambiguity_reason) {
      parts.push("Ambiguity: " + c.decision.ambiguity_reason);
    }
    for (const candidate of c.decision.candidates.filter((item) => !item.selected).slice(0, 5)) {
      parts.push(
        "Candidate rejected: " + [candidate.command, ...candidate.args].join(" ") + " (" + candidate.reason + ")"
      );
    }
  }
  if (c.failureDetail) parts.push("Detail: " + c.failureDetail);
  if (c.unboundPlaceholders && c.unboundPlaceholders.length > 0) {
    parts.push("Unbound placeholders: " + c.unboundPlaceholders.join(", "));
  }
  if (c.blockedReason) parts.push("Blocked: " + c.blockedReason);
  if (c.error) parts.push("Error: " + c.error);
  for (const v of c.verification.filter((vv) => !vv.ok)) parts.push("Verify: " + v.message);
  if (c.initialFailure) {
    const err = c.initialFailure.stderr || c.initialFailure.stdout;
    if (err.trim()) parts.push("Initial output:\n" + err.trim().slice(0, 2000));
  }
  return parts.join("\n");
}
