import type { ExtractedAdvice } from "../types/result.js";
import { stripAnsi } from "./extractor.js";
import { tokenizeCommandLine } from "./tokenizer.js";

// Strictly matches <token> and {token}. Bare $VAR and ALL_CAPS words (e.g.
// HEAD, JSON) are intentionally ignored to avoid false positives.
const UNBOUND_PLACEHOLDER_PATTERN = /<[A-Za-z_][A-Za-z0-9_.-]*>|\{[A-Za-z_][A-Za-z0-9_.-]*\}/g;

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findUnboundPlaceholders(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  UNBOUND_PLACEHOLDER_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = UNBOUND_PLACEHOLDER_PATTERN.exec(text)) !== null) {
    const token = match[0];
    if (!seen.has(token)) {
      seen.add(token);
      found.push(token);
    }
  }
  return found;
}

export function findUnboundInAdvice(command: string, args: string[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const part of [command, ...args]) {
    for (const token of findUnboundPlaceholders(part)) {
      if (!seen.has(token)) {
        seen.add(token);
        found.push(token);
      }
    }
  }
  return found;
}

export interface SubstitutedCommand {
  command: string;
  args: string[];
  raw: string;
  substituted: boolean;
}

// Single-pass literal replacement (longest keys first) so replacement text is
// never re-scanned or expanded recursively.
export function substitutePlaceholders(
  command: string,
  args: string[],
  raw: string,
  placeholders: Record<string, string> | undefined
): SubstitutedCommand {
  if (!placeholders) return { command, args: [...args], raw, substituted: false };
  const entries = Object.entries(placeholders).filter(([key]) => key.length > 0);
  if (entries.length === 0) return { command, args: [...args], raw, substituted: false };

  const ordered = entries.sort((a, b) => b[0].length - a[0].length);
  const lookup = new Map<string, string>(ordered);
  const pattern = new RegExp(ordered.map(([key]) => escapeRegexLiteral(key)).join("|"), "g");
  let substituted = false;

  const replaceOnce = (text: string): string =>
    text.replace(pattern, (match) => {
      substituted = true;
      return lookup.get(match) ?? match;
    });

  return {
    command: replaceOnce(command),
    args: args.map(replaceOnce),
    raw: replaceOnce(raw),
    substituted
  };
}

export interface CustomExtractSpec {
  pattern: string;
  group?: string;
}

export function extractWithCustomPattern(
  stdout: string,
  stderr: string,
  spec: CustomExtractSpec
): ExtractedAdvice[] {
  let re: RegExp;
  try {
    re = new RegExp(spec.pattern);
  } catch {
    return [];
  }

  const out: ExtractedAdvice[] = [];
  const streams: Array<{ text: string; source: "stderr" | "stdout" }> = [
    { text: stderr, source: "stderr" },
    { text: stdout, source: "stdout" }
  ];

  for (const { text, source } of streams) {
    const clean = stripAnsi(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const match = re.exec(clean);
    if (!match) continue;
    const captured = spec.group ? match.groups?.[spec.group] : (match[1] ?? match[0]);
    if (captured === undefined) continue;
    const raw = captured.trim();
    if (raw.length === 0 || raw.length > 300 || raw.includes("\n") || raw.includes("\r")) continue;
    const tokenized = tokenizeCommandLine(raw);
    if (!tokenized) continue;

    const before = clean.slice(0, match.index);
    const lines = before.split("\n");
    const line = lines.length;
    const column = (lines[lines.length - 1] ?? "").length;
    out.push({
      command: tokenized.command,
      args: tokenized.args,
      raw,
      source,
      line,
      column,
      confidence: 0.95,
      pattern: "custom-pattern"
    });
  }

  return out;
}
