# Changelog

## 0.4.3 (2026-12-29)

### Security & Hardening

- Hardened `ContainerBackend` (`src/runner/container-backend.ts`, #27) by
  setting `extendEnv: false` with an explicit host client allowlist
  (`buildContainerClientEnv`) across `preflight`, `runStep`, and
  `forceRemoveContainer`, and stripping protected host client keys
  (`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `CONTAINER_HOST`, `HOME`,
  `PATH`, etc.) inside `filterContainerEnv` before building `-e KEY` args.
- Closed remaining symlink-containment gaps (#30): switched
  `kase.workspace?.root` in `src/runner/runner.ts` to
  `resolveInWorkspaceReal`, checked `realpath(src)` against
  `realpath(projectDir)` unconditionally for every `workspace.copy` entry in
  `src/runner/workspace.ts` (catching leaf symlinks, files under symlinked
  parents like `out-link/secret.txt`, and dangling symlinks), and walked
  ancestors / ran `resolveInWorkspaceReal` on `ENOENT`/`ENOTDIR` for relative
  container `step.cwd`.
- Extended `src/safety/command-check.ts` on top of #35 to unwrap wrapper
  binaries (`env`, `nice`, `nohup`, `timeout`, `stdbuf`, `time`; blocking
  `env -S`/`--split-string`), block `xargs` by default, and block inline eval
  and destructive flags (`node`/`bun -e/--eval/-p/--print`,
  `python*`/`py -c/--command`, `ruby -e/--eval`, `perl -e/-E`,
  `php -r/--run`, `deno eval`, `find -delete/-exec/-execdir/-ok/-okdir`,
  `curl` file-read/upload flags `-d @...`/`--data* @...`/`-F`/`-T`, and
  `git push --force/-f/--force-with-lease`).
- Clarified the local guardrail vs. container OS-sandbox threat model, POSIX
  `HOME` credential-file tradeoff, and fork-PR CI guidance in `README.md`,
  `docs/safety.md`, and `docs/github-action.md`; added a commented
  `safety.allowedCommands` example to `recurspec init` (`src/cli/commands/init.ts`).

### Fixed & Improved (Community Contributions)

- Fixed even-length `summary.hops.median` calculation in
  `src/reporting/summary.ts` (#32, fixes #24 — thanks @zakehowell).
- Validated CLI `--seed` in `src/cli.ts` and `src/cli/commands/test.ts`,
  rejecting empty/non-finite values with exit code `2` and the JSON error
  envelope (#33, fixes #23 — thanks @tang94454-hub).
- Blocked combined POSIX shell short-flag clusters (`-ec`, `-lc`, `-xc`, `-ce`)
  and PowerShell parameter abbreviations (`-co`, `-com`, `-en`, `-enc`, `-fi`)
  in `src/safety/command-check.ts` (#35, fixes #29 — thanks @Vuap12).
- Surfaced `ambiguity_reason` (falling back to `evidence`) and verbose
  `rank_reason` in `src/reporting/terminal.ts` (#36, fixes #25 — thanks
  @sarthakshetty94).
- Restricted `recurspec discover` probe environments to the minimal host
  allowlist via `buildHostEnv` in `src/runner/env.ts` and
  `src/discovery/discover.ts` (#37, fixes #28 — thanks @Vuap12).

## 0.4.2 (2026-12-26)

### Fixed

- Fixed negated `execute-phrase` matching (`could not execute ...`) and
  rejected prose stopwords (`because`, `while`, `again`, `later`, `first`,
  `instead`) in `src/recovery/extractor.ts`.
- Filtered descriptive ``The `<cmd>` command ...`` backtick spans and bare
  filenames / single-word identifiers from `inline-backticks` extraction;
  `examples/real-world/uv/` (`uv-missing-pyproject`) now returns
  `NO_RECOVERY_ADVICE` directly without `knownBroken`.
- Added blank-line-tolerant indented continuation extraction for
  `To ..., use` (`git push`) and `To ..., run:` (`dotnet new`) lead-ins.
- Added a `rankCandidates` tie-breaker placing non-help fix commands above
  `help` commands on equal confidence (`src/recovery/ranking.ts`).
- Prevented `hygiene.copyPasteSafe` false positives on wrapped English prose
  sentences containing inline code spans (`src/recovery/chrome.ts`).

## 0.4.1

### Security & Fixes

- Prevented parent `process.env` secrets from leaking into child processes by
  setting `extendEnv: false` on `execa` calls in `src/runner/process.ts`, while
  adding minimal POSIX passthrough variables (`HOME`, `TMPDIR`) alongside `PATH`
  and Windows system variables in `src/runner/env.ts`.
- Added centralized symlink-aware workspace containment
  (`resolveInWorkspaceReal` in `src/safety/paths.ts`), walking to the nearest
  existing ancestor and checking dangling symlinks via `readlink`, and applied
  it across file assertions (`src/assertions/files.ts`), JSON assertions
  (`src/assertions/json.ts`), workspace/mutation operations
  (`src/runner/workspace.ts`), and `resolveStepCwd` (`src/runner/process.ts`).
- Fixed `resolveExecutable` (`src/runner/resolve-exe.ts`) to require
  `statSync(p).isFile()` (so directories with `+x` on POSIX do not pass) and
  to resolve relative executable paths against the execution `cwd` rather than
  `process.cwd()`, threaded through `ExecutionBackend.checkExecutable`.
- Implemented cross-platform process-tree termination on step timeout in
  `src/runner/process.ts` (`taskkill /pid <pid> /T /F` on Windows;
  `detached: true` process-group `SIGTERM` with `500ms` `SIGKILL` escalation on
  POSIX) so spawned descendants do not outlive timed-out parents. Both timers
  are cleared in `finally` (and the escalation timer is `.unref()`ed).
- Added explicit threat-model documentation in `docs/safety.md` clarifying the
  local backend guardrails vs. Docker/Podman OS-level isolation boundary.

## 0.4.0

### Added

- Zero-dependency Draft-07 JSON Schema (`schema/recurspec.schema.json`, exported
  as `recurspec/schema.json`) generated from `configSchema` via
  `zod@4.6.7`'s `z.toJSONSchema()` (`pnpm build:schema`,
  `node ./scripts/generate-schema.mjs --check`), `# yaml-language-server`
  modelines on `init` and `discover --write`, editor setup docs, SchemaStore
  submission notes (`docs/schemastore-submission.md`), and schema freshness tests.
- Declarative `recovery.placeholders` (single-pass substitution **before**
  safety checks so bound `<branch>` tokens execute safely while hostile values
  remain `BLOCKED_RECOVERY`), `onUnboundPlaceholder` (`fail` default emitting
  `UNBOUND_PLACEHOLDER` + `unboundPlaceholders`, or `ignore`), and custom
  deterministic `recovery.extract.{pattern,group}` extractors.
- Agent-readiness error contracts and non-TTY hygiene:
  - Structured JSON error contract assertions (`next`/`suggestion`/`fix`,
    `retryable`, `userActionRequired` → `USER_ACTION_REQUIRED`, custom
    dot-path mappings, `expectRetryable`, and `stdoutClean`).
  - Linear-time $O(n)$ ANSI stripper and diagnostic gutter normalization
    (`hint:`, `help:`, `tip:`, `╰─▷`, `╰─▶`, Terraform `│`).
  - Opt-in `hygiene` checks: `copyPasteSafe` (`COLUMNS=80` / configurable
    `columns`), `closedStdinFailFast`, `stderrOnlyErrors`, and `noColorClean`.
- Native JS/TS runner integration: `defineConfig()`, native loading for
  `recurspec.config.{ts,mjs,js}` (YAML discovery priority preserved; clear
  Node `<22.18` `ERR_UNKNOWN_FILE_EXTENSION` guidance), and optional peer
  subpaths `recurspec/vitest` and `recurspec/jest` (`toRecover`,
  `toBlockRecovery`, `toHaveRecoveryStatus`).
- CI triage:
  - YAML 1-indexed `caseLocations` (`CaseResult.source`) and line-mapped GitHub
    Actions `core.error` annotations (POSIX repo-relative paths, 10-error cap,
    overflow notice, `knownBroken` error skipping + warning on unexpected pass).
  - Single-pass-escaped `flowchart LR` Mermaid recovery graphs (450-edge cap),
    `recurspec explain <case> --graph`, collapsible `<details>` traces in
    Markdown/Job Summaries, and a 950 KiB UTF-8-safe Job Summary size guard.
  - `knownBroken` / `knownBrokenReason` (additive `summary.knownBrokenFailed`,
    `summary.unexpectedPasses`), `--baseline <file>`, `--fail-on-regression`,
    `--min-recovery-rate <0-100>`, and matching GitHub Action inputs.
- Official root `SKILL.md` (<60 lines) and `recurspec init --agent-skill`.
- Expanded offline real-world fixtures for `pnpm` (CI-required), `go`
  (CI-required), and `uv` (`optional: true` when not preinstalled on runners),
  plus `optional` manifest support in `scripts/test-real-world.mjs`.

## 0.3.0

### Added

- Pluggable `ExecutionBackend` interface (`src/runner/backend.ts`) with
  `LocalBackend` (`src/runner/local-backend.ts`) and opt-in `ContainerBackend`
  (`src/runner/container-backend.ts`) supporting `docker` and `podman` (#9).
  Includes top-level `backend` config (`runtime`, `image`, `limits: { cpus, memory, pids }`),
  CLI flags (`--backend`, `--image`, `--cpus`, `--memory`, `--pids`), GitHub
  Action inputs, `RunOptions.backend`, additive `CasePlan.backend`, strict
  `--network=none` enforcement for `safety.network: deny`, `--mount` workspace
  isolation, `-e KEY` secret hygiene, orphan container cleanup, fail-loud
  exit-code-2 missing-runtime policy, and `docs/backends.md` with threat model.
- Output assertions (`stdout` and `stderr` with strict `contains`, `notContains`,
  and `matches`) on `verify.commands` steps alongside required exit code `0`
  (#13), exported as `VerifyCommandSpec`. Simplified the `git-unmerged-branch`
  real-world fixture to drop its `check-gone.mjs` wrapper.
- Deterministic `rank_reason` on `CaseResult.decision.candidates[]` and
  `ambiguity_reason` on `CaseResult.decision` (omitted on unambiguous cases)
  (#3), plus `Ambiguity:` context in JUnit failures (#12) and `ambiguity_reason`
  fallback in Markdown reporting and Action Job Summaries.
- Offline end-to-end regression tests for `recurspec discover` and
  `recurspec discover --write` including YAML/schema/CLI validation (#14).
- Documentation for `custom` verification mode with `verify.commands` output
  assertions (#8) and the `--dry-run` planning workflow with CLI-generated
  human output and JSON plan field reference (#15).
- Ordered multi-command recovery for diagnostics that prescribe a required
  sequence: a bare `Run`/`Try`/`Execute` label with complementary setting
  commands sharing one executable, an inline `then` connector, or a structured
  JSON `recovery.commands` array marked with `"sequence": true`. Every step is
  safety checked and counted against `maxHops`. The whole sequence is
  preflighted before its first member runs, and an insufficient hop budget
  refuses the remaining sequence instead of running a partial one. Required
  follow-ups are appended FIFO after pending steps.
- Structured recovery is backward compatible: without `"sequence": true`, a
  multi-command array remains `AMBIGUOUS_RECOVERY`. Declaration order is
  authoritative for both tuple and object commands; ranking never reorders
  execution.
- Conservative alternative detection (`one of`, `either`, `or`, `optionally`,
  inline `or` under a bare label, trailing per-option annotations, mixed
  executables, final-value-only differences, and non-setting commands such as
  `docker build` or `git remote add`). These remain `AMBIGUOUS_RECOVERY` and
  execute nothing.
- Additive recovery diagnostics: optional `decision`
  (`none`/`single`/`sequence`/`steps`/`ambiguous`, evidence, ranked candidates
  with selection/rejection reasons) and per-candidate `group` metadata.
  JSON exposes both; `--verbose` terminal output explains ranking; JUnit
  failures include completion mode, the executed recovery chain, decision
  evidence, and rejected candidates; Markdown ambiguous cells include evidence.
- Real-world suite now prints tool versions, reports skips with reasons, fails
  when an expected case is missing, counts expected negatives separately, and
  supports `--require-all`. CI runs it with `--require-all`, so missing tool
  binaries are failures rather than silent skips. Malformed JSON reports and
  CLI error envelopes are reported cleanly instead of crashing the harness.

### Fixed

- Fenced recovery commands now report the real diagnostic line (the line after
  the opening fence), and CRLF output is normalized before extraction.
  Multiple commands on one line are ordered by their textual column, so
  `Try A then run B` no longer executes in reverse.
- Secret redaction (`maskSecrets`) now reads `effectiveEnv` including
  `mutate.envSet` values and masks `extractedAdvice`, `decision`
  (`evidence`, `ambiguity_reason`, and candidate `command`/`args`/`reason`/
  `rank_reason`), `verification`, `safetyEvaluations`, `trace`, `warnings`,
  `failureDetail`, `blockedReason`, and `error` before rendering in JSON,
  JUnit, Markdown, or terminal reporters.
- Updated production dependencies to resolve all `pnpm audit --prod`
  advisories: `cross-spawn` `7.1.2` (critical/high Windows spawning fixes via
  `execa`), `undici` `6.29.2` (high/moderate fixes via `@actions/core`), and
  `zod` `^4.6.6` (resolved `4.6.7`, high memory-exhaustion fix; internal-only
  schema update with no public API changes).
- Inline `or`/`either` connectors now override a surrounding bare `Run` label,
  and fenced label blocks are grouped without counting fence delimiters.
- Complementary sequence detection is limited to setting-like commands and
  recognizes interpreter-prefixed forms (`node tool.mjs config --set ...`),
  rejecting docker-build and git-remote false positives.
- Cargo real-world false positive: the `cargo new`/`cargo init` fixture no
  longer passes by initializing the workspace root. The advice runs inside the
  intended project, and goal verification checks `proj/Cargo.toml`,
  `cargo metadata --no-deps --manifest-path Cargo.toml`, and that the parent
  stays uninitialized. A parent-directory fixture documents the honest
  `VERIFY_FAILED` limitation when the advice omits the target path.
- Relative step `cwd` is now resolved against the case workspace (or
  `workspace.root`), never against the RecurSpec process cwd. Relative paths
  that traverse outside it, or that resolve through an outside symlink, are
  refused; absolute paths are unchanged.
- Verbose terminal output now shows safety verdicts even when decision
  candidates are present, so a blocked command is never displayed without the
  reason it was blocked.
- Explicit `recovery.steps` are safety-preflighted and fail rather than being
  silently truncated when they exceed `maxHops`.
- `Run one of ...`-style prose no longer yields a phantom `one` candidate.
- Workspace path containment uses segment-aware checks so legitimate
  dot-prefixed directories such as `..cache` are allowed while `..`
  traversal and symlink escapes remain refused.
- Git missing-identity real-world cases now force `user.useConfigOnly=true`
  through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0`, so the
  failure is deterministic on every platform instead of depending on the
  runner hostname.

## 0.2.0

### Added

- First-class GitHub Action (`action.yml`, `runs.using: node24`): run
  recovery contracts in CI with `uses: chrisriv10/RecurSpec@v0.2.0`, with no
  caller-side Node or pnpm setup. See `docs/github-action.md`.
- Action Job Summary with pass/fail/total counts and the Markdown report
  table, reusing the product reporter.
- Structured Action outputs (`status`, `passed`, `failed`, `total`) plus
  optional JUnit and Markdown report files with absolute output paths.
- Action dry-run, case/tag filtering, fail-fast, and seed support.
- Workflow-command injection hardening for Action logs: tool output lines
  shaped like `::name::` or `::name params::` commands are neutralized in
  log output while report files stay byte-identical to CLI renderers.
- Markdown reporter preserves ambiguity candidate commands (#11).

### Fixed

- Eliminated concurrent `dist` rebuilds across Vitest workers by building
  once in global setup, fixing a Windows-only flaky CLI test.

## 0.1.0

### Added

- Recovery contracts for command-line tools.
- Recovery command extraction from stdout and stderr.
- Retry, goal, and custom completion modes.
- Multi-step recovery chains and loop detection.
- Command safety checks.
- Temporary workspace isolation.
- Human, JSON, JUnit, and Markdown reporters.
- Dry-run planning.
- Real CLI fixtures for Git, Cargo, and npm.
