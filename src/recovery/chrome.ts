import type { ExtractedAdvice } from "../types/result.js";

// Single-pass O(n) ANSI escape stripper (zero regex backtracking / ReDoS risk).
// Handles CSI (ESC [ ... final), OSC (ESC ] ... BEL | ESC \), and 2-byte Fe
// sequences (ESC @ through ESC _).
export function stripAnsiLinear(text: string): string {
  if (!text.includes("\u001b")) return text;
  const len = text.length;
  let out = "";
  let chunkStart = 0;
  let i = 0;

  while (i < len) {
    if (text.charCodeAt(i) !== 0x1b) {
      i += 1;
      continue;
    }
    if (i > chunkStart) out += text.slice(chunkStart, i);
    if (i + 1 >= len) {
      i = len;
      chunkStart = len;
      break;
    }
    const next = text.charCodeAt(i + 1);
    if (next === 0x5b) {
      // CSI: ESC [ params (0x20-0x3f) final (0x40-0x7e)
      let j = i + 2;
      while (j < len) {
        const code = text.charCodeAt(j);
        if (code >= 0x20 && code <= 0x3f) {
          j += 1;
          continue;
        }
        if (code >= 0x40 && code <= 0x7e) {
          j += 1;
        }
        break;
      }
      i = j;
      chunkStart = i;
      continue;
    }
    if (next === 0x5d) {
      // OSC: ESC ] payload (BEL or ESC \)
      let j = i + 2;
      while (j < len) {
        const code = text.charCodeAt(j);
        if (code === 0x07) {
          j += 1;
          break;
        }
        if (code === 0x1b && j + 1 < len && text.charCodeAt(j + 1) === 0x5c) {
          j += 2;
          break;
        }
        j += 1;
      }
      i = j;
      chunkStart = i;
      continue;
    }
    if (next >= 0x40 && next <= 0x5f) {
      i += 2;
      chunkStart = i;
      continue;
    }
    i += 1;
    chunkStart = i;
  }

  if (chunkStart < len) out += text.slice(chunkStart);
  return out;
}

export function containsAnsi(text: string): boolean {
  return text.includes("\u001b") && stripAnsiLinear(text) !== text;
}

// Diagnostic gutter glyphs emitted by miette, uv, Rich, Terraform, and similar CLIs.
const BOX_GUTTER_PREFIX = /^\s*(?:[\u2500-\u257F\u2580-\u259F\u25B6\u25B7\u25B8\u25B9\u25BA\u25BB\u2B95\u279C\u279E\u27A4]+\s*)+/;
const BOX_GLYPH_ANY = /[\u2500-\u257F\u2580-\u259F\u25B6\u25B7\u25B8\u25B9\u25BA\u25BB\u21A9\u21B5\u23CE]/;
const GUTTER_LABEL_PREFIX = /^(?:hint|help|tip)\s*:\s+(.+)$/i;
const NEW_SECTION_LEAD = /^\s*(?:error|warning|note|hint|help|tip|run|try|execute|\$|>)\b/i;

export function stripDiagnosticGutter(line: string): { text: string; hadChrome: boolean } {
  const match = BOX_GUTTER_PREFIX.exec(line);
  if (!match) return { text: line, hadChrome: false };
  return { text: line.slice(match[0].length), hadChrome: true };
}

export function hasBoxDrawingChrome(text: string): boolean {
  return BOX_GLYPH_ANY.test(text);
}

export function extractGutterLabelCommand(line: string): { text: string; hadChrome: boolean } | null {
  const stripped = stripDiagnosticGutter(line);
  const label = GUTTER_LABEL_PREFIX.exec(stripped.text);
  if (!label || !label[1]) return null;
  const labelWord = stripped.text.slice(0, stripped.text.indexOf(":")).trim().toLowerCase();
  // Plain "hint:" lines without box-drawing chrome keep extractor.ts's stricter
  // 2-space rule so git prose hints ("hint: preference for all...") stay inert.
  if (labelWord === "hint" && !stripped.hadChrome) return null;
  return { text: label[1], hadChrome: stripped.hadChrome };
}

export interface CopyPasteEvaluation {
  ok: boolean;
  issues: string[];
}

function isProseLineWithInlineSpan(rawLine: string, item: ExtractedAdvice): boolean {
  if (item.pattern !== "inline-backticks") return false;
  const escaped = item.raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const inlineSpanRe = new RegExp("`" + escaped + "`");
  const match = inlineSpanRe.exec(rawLine);
  if (!match) return false;
  const before = rawLine.slice(0, match.index);
  const after = rawLine.slice(match.index + match[0].length);
  return (
    /\b(?:the|a|an|that|this|with|using)\s*$/i.test(before) &&
    /^\s+[a-z]/.test(after)
  );
}

export function evaluateCopyPasteSafe(
  output: string,
  advice: ExtractedAdvice[],
  columns = 80
): CopyPasteEvaluation {
  const clean = stripAnsiLinear(output).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = clean.split("\n");
  const issues: string[] = [];

  for (const item of advice) {
    const lineIdx = item.line - 1;
    const rawLine = lines[lineIdx] ?? "";
    const nextRawLine = lines[lineIdx + 1];

    // Descriptive prose sentences merely containing an inline code span (e.g.
    // "The `npm ci` command can only install with an existing package-lock.json or")
    // are not wrapped recovery commands.
    if (isProseLineWithInlineSpan(rawLine, item)) continue;

    if (hasBoxDrawingChrome(item.raw)) {
      issues.push(
        "line " + item.line + ": suggested command contains box-drawing or wrap glyphs (" + JSON.stringify(item.raw) + ")."
      );
    }

    // Hard line wrap right at or past the configured column boundary.
    if (rawLine.length >= columns - 2 && nextRawLine !== undefined) {
      const nextStripped = stripDiagnosticGutter(nextRawLine).text.trim();
      const currentEndsCleanly = /[`'").;:]$/.test(rawLine.trim());
      if (nextStripped.length > 0 && !currentEndsCleanly && !NEW_SECTION_LEAD.test(nextStripped)) {
        issues.push(
          "line " + item.line + ": command appears hard-wrapped near column " + columns + " (" + JSON.stringify(item.raw) + ")."
        );
      }
    }

    // Check for backtick-delimited inline commands broken across consecutive lines.
    const backticksBefore = (rawLine.match(/`/g) ?? []).length;
    if (backticksBefore % 2 === 1 && nextRawLine !== undefined && nextRawLine.includes("`")) {
      issues.push(
        "line " + item.line + ": backtick-quoted command wraps across a line break at column " + columns + "."
      );
    }

    // Check for a trailing line-continuation hyphen or backslash breaking a command.
    const trimmed = rawLine.trimEnd();
    if (trimmed.endsWith("\\") || /[A-Za-z0-9]-$/.test(trimmed)) {
      if (nextRawLine !== undefined && stripDiagnosticGutter(nextRawLine).text.trim().length > 0) {
        issues.push(
          "line " + item.line + ": suggested command is split across lines with a continuation marker."
        );
      }
    }
  }

  return { ok: issues.length === 0, issues: [...new Set(issues)] };
}
