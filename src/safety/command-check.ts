import { splitShellWords } from "../util/shlex.js";

export interface CommandCheck {
  ok: boolean;
  reason?: string;
}

export interface SafetyOptions {
  shell?: boolean;
  allowedCommands?: string[];
  deniedCommands?: string[];
  allowPipes?: boolean;
  allowRedirection?: boolean;
  caseAllowCommands?: string[];
  caseDenyCommands?: string[];
}

const ALWAYS_DANGEROUS = new Set([
  "sudo",
  "su",
  "shutdown",
  "reboot",
  "halt",
  "poweroff",
  "mkfs",
  "dd",
  "format",
  "diskpart"
]);

// Delete-family commands get the same treatment as rm: relative, in-workspace
// targets are allowed, but filesystem roots, absolute paths, and parent
// traversal are refused.
const DELETE_COMMANDS = new Set(["rm", "del", "erase", "rmdir", "rd"]);

const WRAPPER_COMMANDS = new Set(["env", "nice", "nohup", "timeout", "stdbuf", "time"]);
const MAX_WRAPPER_DEPTH = 8;

const ENV_VALUE_FLAGS = new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0", "--block-signal", "--default-signal", "--ignore-signal"]);
const NICE_VALUE_FLAGS = new Set(["-n", "--adjustment"]);
const TIMEOUT_VALUE_FLAGS = new Set(["-s", "--signal", "-k", "--kill-after"]);
const STDBUF_VALUE_FLAGS = new Set(["-i", "--input", "-o", "--output", "-e", "--error"]);
const TIME_VALUE_FLAGS = new Set(["-f", "--format", "-o", "--output"]);
const GIT_GLOBAL_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix", "--config-env"]);

const CURL_DATA_VALUE_FLAGS = new Set([
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "--json"
]);
const CURL_FORM_VALUE_FLAGS = new Set(["-F", "--form", "--form-string"]);
const CURL_UPLOAD_FLAGS = new Set(["-T", "--upload-file"]);

function normalizeCommandBase(command: string): string {
  const exe = command.trim();
  const base = exe.split("/").pop()?.split("\\").pop() ?? exe;
  return base.toLowerCase().replace(/\.exe$/, "").replace(/\.cmd$/, "").replace(/\.bat$/, "");
}

function unwrapWrapper(
  lowerBase: string,
  args: string[]
): { command: string; args: string[] } | { blocked: string } | null {
  let i = 0;
  let sawTimeoutDuration = false;
  while (i < args.length) {
    const arg = args[i] ?? "";
    if (arg === "--") {
      i += 1;
      break;
    }
    if (lowerBase === "env") {
      if (arg === "-S" || arg === "--split-string" || arg.startsWith("-S") && arg.length > 2 || arg.startsWith("--split-string=")) {
        return { blocked: "Using env -S/--split-string to execute a command string is blocked." };
      }
      if (ENV_VALUE_FLAGS.has(arg)) {
        i += 2;
        continue;
      }
      if (arg.startsWith("-")) {
        i += 1;
        continue;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
        i += 1;
        continue;
      }
      break;
    }
    if (lowerBase === "nice") {
      if (NICE_VALUE_FLAGS.has(arg)) {
        i += 2;
        continue;
      }
      if (arg.startsWith("-")) {
        i += 1;
        continue;
      }
      break;
    }
    if (lowerBase === "nohup") {
      if (arg.startsWith("-")) {
        i += 1;
        continue;
      }
      break;
    }
    if (lowerBase === "timeout") {
      if (TIMEOUT_VALUE_FLAGS.has(arg)) {
        i += 2;
        continue;
      }
      if (arg.startsWith("-")) {
        i += 1;
        continue;
      }
      if (!sawTimeoutDuration) {
        sawTimeoutDuration = true;
        i += 1;
        continue;
      }
      break;
    }
    if (lowerBase === "stdbuf") {
      if (STDBUF_VALUE_FLAGS.has(arg)) {
        i += 2;
        continue;
      }
      if (arg.startsWith("-")) {
        i += 1;
        continue;
      }
      break;
    }
    if (lowerBase === "time") {
      if (TIME_VALUE_FLAGS.has(arg)) {
        i += 2;
        continue;
      }
      if (arg.startsWith("-")) {
        i += 1;
        continue;
      }
      break;
    }
    break;
  }
  const inner = args[i];
  if (!inner) return null;
  return { command: inner, args: args.slice(i + 1) };
}

function checkEvalOrDestructiveFlags(lowerBase: string, exe: string, args: string[]): string | null {
  if (lowerBase === "node" || lowerBase === "bun") {
    if (
      args.some(
        (a) =>
          a === "--eval" ||
          a.startsWith("--eval=") ||
          a === "--print" ||
          a.startsWith("--print=") ||
          /^-[A-Za-z]*[ep][A-Za-z]*$/.test(a)
      )
    ) {
      return "Inline code evaluation via " + JSON.stringify(exe) + " is blocked by default.";
    }
  }
  if (/^(python\d*(\.\d+)?|py)$/.test(lowerBase)) {
    if (args.some((a) => a === "--command" || a.startsWith("--command=") || /^-[A-Za-z]*c[A-Za-z]*$/.test(a))) {
      return "Inline code evaluation via " + JSON.stringify(exe) + " is blocked by default.";
    }
  }
  if (lowerBase === "ruby") {
    if (args.some((a) => a === "--eval" || a.startsWith("--eval=") || /^-[A-Za-z]*e[A-Za-z]*$/.test(a))) {
      return "Inline code evaluation via " + JSON.stringify(exe) + " is blocked by default.";
    }
  }
  if (lowerBase === "perl") {
    if (args.some((a) => /^-[A-Za-z]*[eE][A-Za-z]*$/.test(a))) {
      return "Inline code evaluation via " + JSON.stringify(exe) + " is blocked by default.";
    }
  }
  if (lowerBase === "php") {
    if (args.some((a) => a === "--run" || a.startsWith("--run=") || /^-[A-Za-z]*r[A-Za-z]*$/.test(a))) {
      return "Inline code evaluation via " + JSON.stringify(exe) + " is blocked by default.";
    }
  }
  if (lowerBase === "deno") {
    const firstNonFlag = args.find((a) => !a.startsWith("-"));
    if (firstNonFlag?.toLowerCase() === "eval") {
      return "Inline code evaluation via \"deno eval\" is blocked by default.";
    }
  }
  if (lowerBase === "find") {
    const hit = args.find((a) => a === "-delete" || a === "-exec" || a === "-execdir" || a === "-ok" || a === "-okdir");
    if (hit) {
      return "find with " + hit + " is blocked by default.";
    }
  }
  if (lowerBase === "curl") {
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i] ?? "";
      const next = args[i + 1] ?? "";
      if (CURL_UPLOAD_FLAGS.has(a) || a.startsWith("--upload-file=") || (a.startsWith("-T") && a.length > 2)) {
        return "curl file upload (-T/--upload-file) is blocked by default.";
      }
      if (CURL_DATA_VALUE_FLAGS.has(a) && next.startsWith("@")) {
        return "curl file-read data flag (" + a + " @...) is blocked by default.";
      }
      if (a.startsWith("-d@")) {
        return "curl file-read data flag (-d@...) is blocked by default.";
      }
      const eqIdx = a.indexOf("=");
      if (eqIdx > 0) {
        const flag = a.slice(0, eqIdx);
        const val = a.slice(eqIdx + 1);
        if (CURL_DATA_VALUE_FLAGS.has(flag) && val.startsWith("@")) {
          return "curl file-read data flag (" + flag + "=@...) is blocked by default.";
        }
        if (CURL_FORM_VALUE_FLAGS.has(flag) && /(^|[^\\])[@<]/.test(val.includes("=") ? val.slice(val.indexOf("=") + 1) : val)) {
          return "curl form file-read/upload (" + flag + ") is blocked by default.";
        }
      }
      if (CURL_FORM_VALUE_FLAGS.has(a)) {
        const payload = next.includes("=") ? next.slice(next.indexOf("=") + 1) : next;
        if (payload.startsWith("@") || payload.startsWith("<")) {
          return "curl form file-read/upload (" + a + ") is blocked by default.";
        }
      } else if (a.startsWith("-F") && a.length > 2) {
        const rest = a.slice(2);
        const payload = rest.includes("=") ? rest.slice(rest.indexOf("=") + 1) : rest;
        if (payload.startsWith("@") || payload.startsWith("<")) {
          return "curl form file-read/upload (-F) is blocked by default.";
        }
      }
    }
  }
  if (lowerBase === "git") {
    let i = 0;
    while (i < args.length) {
      const a = args[i] ?? "";
      if (a === "--") {
        i += 1;
        break;
      }
      if (GIT_GLOBAL_VALUE_FLAGS.has(a)) {
        i += 2;
        continue;
      }
      if (a.startsWith("-")) {
        i += 1;
        continue;
      }
      break;
    }
    if ((args[i] ?? "").toLowerCase() === "push") {
      const pushArgs = args.slice(i + 1);
      const force = pushArgs.find(
        (a) => a === "--force" || a === "-f" || a === "--force-with-lease" || a.startsWith("--force-with-lease=")
      );
      if (force) {
        return "git push with " + force + " is blocked by default.";
      }
    }
  }
  return null;
}

// POSIX shells accept combined short-option clusters, so -ec, -lc, -ce, etc.
// execute a code string just like -c. Long options such as --check or
// --version do not match because they start with a second dash.
const POSIX_SHELL_STRING_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;

// PowerShell accepts unambiguous prefixes of its parameter names, so -enc,
// -com, -fi, and similar abbreviations execute code just like the full
// -EncodedCommand, -Command, and -File parameters. Unrelated parameters such
// as -NoProfile, -ExecutionPolicy, and -ConfigurationName are not prefixes
// of these names and stay allowed.
const POWERSHELL_STRING_PARAMS = ["command", "commandwithargs", "encodedcommand", "file"];
const POWERSHELL_STRING_ALIASES = new Set(["c", "cwa", "e", "ec", "f"]);

function isPowerShellStringFlag(arg: string): boolean {
  const match = /^[-/]([A-Za-z]+)$/.exec(arg);
  if (!match) return false;
  const name = (match[1] ?? "").toLowerCase();
  return POWERSHELL_STRING_ALIASES.has(name) || POWERSHELL_STRING_PARAMS.some((param) => param.startsWith(name));
}

const SHELL_STRING_FLAGS: Record<string, RegExp> = {
  sh: POSIX_SHELL_STRING_FLAG,
  bash: POSIX_SHELL_STRING_FLAG,
  dash: POSIX_SHELL_STRING_FLAG,
  zsh: POSIX_SHELL_STRING_FLAG,
  fish: POSIX_SHELL_STRING_FLAG,
  cmd: /^\/[ck]$/i
};

function isAbsoluteTarget(arg: string): boolean {
  const t = arg.trim().replace(/^["']+|["']+$/g, "");
  // Windows-style short flags (/s, /q, /f) are not paths.
  if (/^\/?[A-Za-z]{1,3}$/.test(t)) return false;
  return t.startsWith("/") || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith("\\\\") || t === "~" || t.startsWith("~/");
}

function hasShellMetacharacters(text: string): { found: string | null } {
  const patterns: Array<[RegExp, string]> = [
    [/\$\(.+\)/, "command substitution $(...)"],
    [/`[^`]*`/, "command substitution with backticks"],
    [/\|\s*sh\b/, "piping into a shell"],
    [/\|\s*bash\b/, "piping into a shell"],
    [/\bcurl\b.*\|\s*sh\b/, "curl piped into a shell"],
    [/\bwget\b.*\|\s*sh\b/, "wget piped into a shell"],
    [/\|\s*(powershell|pwsh|python3?|perl|ruby|php|node)\b/, "piping into an interpreter"],
    [/Invoke-Expression/, "PowerShell Invoke-Expression"],
    [/\/c\s+format\b/i, "shell format command"]
  ];
  for (const [re, label] of patterns) {
    if (re.test(text)) return { found: label };
  }
  return { found: null };
}

function containsChaining(text: string): string | null {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\u0027" && !inDouble) { inSingle = !inSingle; continue; }
    if (ch === "\"" && !inSingle) { inDouble = !inDouble; continue; }
    if (inSingle || inDouble) continue;
    const two = text.slice(i, i + 2);
    if (two === "&&" || two === "||") return two;
    if (ch === ";") return ";";
  }
  return null;
}

export function checkCommandSafety(command: string, args: string[], options: SafetyOptions = {}, wrapperDepth = 0): CommandCheck {
  const exe = command.trim();
  const lowerBase = normalizeCommandBase(exe);

  const denied = new Set([
    ...(options.deniedCommands ?? []).map((s) => s.toLowerCase()),
    ...(options.caseDenyCommands ?? []).map((s) => s.toLowerCase())
  ]);
  if (denied.has(lowerBase) || denied.has(exe.toLowerCase())) {
    return { ok: false, reason: "Command " + JSON.stringify(exe) + " is on the deny list for this case." };
  }
  if (ALWAYS_DANGEROUS.has(lowerBase)) {
    return { ok: false, reason: "Command " + JSON.stringify(exe) + " is never allowed (dangerous system command)." };
  }
  if (lowerBase === "xargs") {
    return { ok: false, reason: "Command \"xargs\" is blocked by default (executes arbitrary commands from stdin)." };
  }

  if (WRAPPER_COMMANDS.has(lowerBase)) {
    if (wrapperDepth >= MAX_WRAPPER_DEPTH) {
      return { ok: false, reason: "Nested wrapper commands exceeded safety inspection limit." };
    }
    const unwrapped = unwrapWrapper(lowerBase, args);
    if (unwrapped && "blocked" in unwrapped) {
      return { ok: false, reason: unwrapped.blocked };
    }
    if (unwrapped) {
      const innerCheck = checkCommandSafety(unwrapped.command, unwrapped.args, options, wrapperDepth + 1);
      if (!innerCheck.ok) return innerCheck;
    }
  }

  const evalOrDestructive = checkEvalOrDestructiveFlags(lowerBase, exe, args);
  if (evalOrDestructive) {
    return { ok: false, reason: evalOrDestructive };
  }

  const shellFlag = SHELL_STRING_FLAGS[lowerBase];
  const hasShellStringFlag =
    lowerBase === "powershell" || lowerBase === "pwsh"
      ? args.some(isPowerShellStringFlag)
      : shellFlag !== undefined && args.some((a) => shellFlag.test(a));
  if (hasShellStringFlag) {
    return { ok: false, reason: "Executing a code string via " + JSON.stringify(exe) + " is blocked. Only fixed argv commands run without a shell." };
  }

  if (lowerBase === "powershell" || lowerBase === "pwsh") {
    if (args.some((a) => /\.(ps1|psm1|psd1)$/i.test(a.trim().replace(/^["']+|["']+$/g, "")))) {
      return { ok: false, reason: "Executing a script via " + JSON.stringify(exe) + " is blocked. Only fixed argv commands run without a shell." };
    }
  }

  if (DELETE_COMMANDS.has(lowerBase)) {
    const joined = args.join(" ");
    if (/(^|\s)(\/|\*)(($|\s))/.test(joined) || args.includes("-rf") && (args.includes("/") || args.includes("/*"))) {
      return { ok: false, reason: exe + " with a filesystem-root target is blocked." };
    }
    if (args.some((a) => a === ".." || a.includes("../") || a.includes("..\\"))) {
      return { ok: false, reason: exe + " with parent-directory traversal is blocked." };
    }
    if (args.some(isAbsoluteTarget)) {
      return { ok: false, reason: exe + " with an absolute path target is blocked. Only workspace-relative paths are allowed." };
    }
  }

  const fullText = [exe, ...args].join(" ");
  const meta = hasShellMetacharacters(fullText);
  if (meta.found) {
    return { ok: false, reason: "Blocked dangerous shell construct: " + meta.found + "." };
  }

  if (!options.shell) {
    const chain = containsChaining(fullText);
    if (chain) {
      return { ok: false, reason: "Command chaining (" + chain + ") requires safety.shell: true, which is off." };
    }
    if (!options.allowPipes && /(^|\s)\|(\s|$)/.test(fullText)) {
      return { ok: false, reason: "Pipes are blocked by default. Set safety.allowPipes: true to opt in." };
    }
    if (!options.allowRedirection && /(^|\s|\d)(>>?|<)(\s|$)/.test(fullText)) {
      return { ok: false, reason: "Shell redirection is blocked by default. Set safety.allowRedirection: true to opt in." };
    }
    for (const token of [exe, ...args]) {
      if (token.includes("\n") || token.includes("\r") || token.includes("\0")) {
        return { ok: false, reason: "Command contains embedded line breaks or null bytes." };
      }
    }
  }

  const allowed = [...(options.allowedCommands ?? []), ...(options.caseAllowCommands ?? [])];
  if (allowed.length > 0) {
    const set = new Set(allowed.map((s) => s.toLowerCase()));
    if (!set.has(lowerBase) && !set.has(exe.toLowerCase())) {
      return { ok: false, reason: "Command " + JSON.stringify(exe) + " is not in safety.allowedCommands." };
    }
  }

  return { ok: true };
}

export function checkRawCommandLine(raw: string, options: SafetyOptions = {}): CommandCheck {
  const tokens = splitShellWords(raw);
  if (!tokens || tokens.length === 0) {
    return { ok: false, reason: "Could not tokenize the suggested command. Refusing to execute it." };
  }
  const [command, ...args] = tokens as [string, ...string[]];
  return checkCommandSafety(command, args, options);
}
