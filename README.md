<p align="center">
  <img src="assets/logo.png" alt="RecurSpec logo" width="320" />
</p>

<h1 align="center">RecurSpec</h1>

<p align="center">
  <strong>Test whether your CLI error messages actually get humans and AI agents unstuck.</strong>
</p>

<p align="center">
  <a href="https://github.com/chrisriv10/RecurSpec/actions/workflows/ci.yml"><img src="https://github.com/chrisriv10/RecurSpec/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/recurspec"><img src="https://img.shields.io/npm/v/recurspec?style=flat-square" alt="npm version" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License" /></a>
  <a href="https://github.com/chrisriv10/RecurSpec"><img src="https://img.shields.io/github/stars/chrisriv10/RecurSpec?style=flat-square&logo=github" alt="GitHub stars" /></a>
</p>

RecurSpec tests recovery paths in command-line tools for both humans and AI coding agents.

When a CLI says:

```text
Error: Project not initialized.
Run `acme init`.
```

a normal test can check that the message exists.

RecurSpec checks that `acme init` actually fixes the problem.

## Install

Requires Node.js 22+.

```bash
npm install -D recurspec
# or
pnpm add -D recurspec
```

## Quick start

```bash
npx recurspec init
# optional: scaffold a local SKILL.md for Claude Code / Codex / Copilot CLI
npx recurspec init --agent-skill
# edit recurspec.yml (with JSON Schema autocomplete) or recurspec.config.ts
npx recurspec validate
npx recurspec test --dry-run
npx recurspec explain <case> --graph
npx recurspec test
```

(With pnpm, use `pnpm exec recurspec ...`.)

Prefer TypeScript? Export `defineConfig(...)` from `recurspec.config.ts` (Node.js
22.18+ native type stripping, or `.mjs`/`.js`), or run recovery contracts
directly inside Vitest or Jest via `recurspec/vitest` and `recurspec/jest`
(`toRecover`, `toBlockRecovery`, `toHaveRecoveryStatus`).

RecurSpec also ships an official [`SKILL.md`](SKILL.md) teaching coding agents
how to author, validate, and run recovery contracts safely.

`init` writes a starter `recurspec.yml` with a runnable Node.js example. Replace
the `node` commands with your own CLI to test a real recovery contract:

```yaml
cases:
  - name: missing-project-config
    workspace:
      write:
        "deploy.mjs": |
          import { existsSync } from "node:fs";
          if (!existsSync(".initialized")) {
            console.error("Project not initialized. Run `node init.mjs` to create it.");
            process.exit(2);
          }
          console.log("Deployed successfully.");
    run:
      command: node
      args: [deploy.mjs]
    failure:
      exitCode: nonzero
      stderr:
        contains: "Project not initialized"
    recovery:
      source: output
    verify:
      rerunOriginal: true
      exitCode: 0
```

## Example output

```text
✓ Placeholder example
  node deploy.mjs → node init.mjs → node deploy.mjs
  recovered in 1 hop · 331ms

✗ The tool suggests a dangerous command that must be blocked
  node demo/acme-cli/acme.mjs deploy
  BLOCKED RECOVERY COMMAND
  Command "sudo" is never allowed (dangerous system command).

  Status: BLOCKED_RECOVERY
```

The bundled demo (`pnpm demo`) mixes passing and deliberately broken recovery paths.

## Tested with real CLIs

The compatibility suite includes offline recovery cases from Git, Cargo, npm, pnpm, Go, and uv (`go` and `uv` marked optional when not installed on a runner).

| Tool | Case | Result |
| --- | --- | --- |
| Git | Missing identity | Pass: two required commands run as an ordered sequence |
| Git | Branch deletion | Goal recovery: branch gone, no retry |
| Git | Divergent pull advice | Ambiguous: three exclusive options |
| Cargo | Existing project directory | Goal recovery: project initialized in place, parent untouched |
| Cargo | Parent-directory `new proj` | Expected negative: advice omits the target path |
| npm | Missing script | Correctly ignored: informational only |
| pnpm | Missing lockfile | Goal recovery: extracted from box-drawing chrome, `pnpm-lock.yaml` created offline |
| pnpm | Missing script | Correctly ignored: `help:` gutter without an executable command |
| Go | Missing `go.mod` | Expected negative with clean stderr-only / `NO_COLOR=1` hygiene |
| uv | `uv lock --check` (no lockfile) | Ambiguous: suggests `uv lock` or `uv sync` (optional locally) |
| uv | Missing `pyproject.toml` | Correctly ignored: no executable recovery command (`NO_RECOVERY_ADVICE`) |

Cargo helped uncover a flaw in RecurSpec's original model. `cargo init` can complete
the user goal even though retrying `cargo new` will still fail. That led to
goal-based verification. A later fixture showed the same advice could pass while
initializing the wrong directory; the fixture now runs the advice inside the
intended project and verifies both the goal and the untouched parent.

Run them with `pnpm test:real-world` (tool versions are printed, missing tools
are skipped explicitly, and expected negative outcomes are counted separately).

## What it catches

Error messages can be correct while their recovery instructions are not.

RecurSpec catches cases where:

* a suggested command no longer exists
* a recovery step is incomplete
* a command succeeds but does not fix the original problem
* one recovery instruction leads to another error
* recovery instructions form a loop
* an error gives ambiguous, unbound-placeholder (`<branch>`), or unsafe instructions
* an agent-facing CLI pollutes `stdout`, leaks ANSI under `NO_COLOR=1`, wraps suggested commands at `COLUMNS=80`, or hangs with `stdin` closed

## Authoring, agent readiness, and CI triage

- **Editor autocomplete (Draft-07 JSON Schema):** `schema/recurspec.schema.json` (exported as `recurspec/schema.json`), with `# yaml-language-server` modelines emitted by `init` and `discover --write`.
- **Declarative placeholders & custom extractors:** bind `<branch>` / `{id}` tokens via `recovery.placeholders` before safety checks (remaining unbound tokens fail cleanly as `UNBOUND_PLACEHOLDER`), or supply `recovery.extract.pattern` / `group`.
- **Agent-readiness contracts:** structured JSON error assertions (`next`/`suggestion`/`fix`, `retryable`, `userActionRequired` → `USER_ACTION_REQUIRED`, `stdoutClean`), linear-time ANSI stripping, diagnostic gutter normalization (`hint:`, `help:`, `tip:`, `╰─▷`, `╰─▶`, `│`), `COLUMNS=80` `copyPasteSafe`, and non-TTY `hygiene` checks.
- **Native JS/TS test runner integration:** `defineConfig`, `recurspec.config.{ts,mjs,js}`, `recurspec/vitest`, and `recurspec/jest`.
- **CI triage:** YAML line-mapped GitHub annotations (10-error cap), Mermaid `flowchart LR` traces in `explain --graph` / Markdown / Job Summaries (1 MiB guard), `knownBroken`, `--baseline` / `--fail-on-regression`, and `--min-recovery-rate`.

## Retry and goal recovery

Some fixes remove a blocker:

```text
deploy
→ login required
→ login
→ deploy
→ success
```

Others replace the failed operation:

```text
cargo new .
→ directory already exists
→ cargo init
→ project initialized
```

RecurSpec supports both (`retry` and `goal`), plus `custom` verification where
`verify.commands` accepts strict `stdout` and `stderr` output assertions
(`contains`, `notContains`, `matches`) alongside exit code `0`. See
[`docs/configuration.md`](docs/configuration.md).

## Safety

Recovery commands are parsed and checked before execution. Shell chaining,
redirection, command substitution, wrapper/eval bypasses (`env`, `nohup`,
`timeout`, `xargs`, `node -e`, `python -c`, `find -delete`, `git push --force`,
and `curl` file uploads), and known destructive commands are blocked by default.
Each case runs in an isolated temporary workspace.

The default `local` filter is a guardrail against buggy or accidental error
hints — **not** an OS-level sandbox against untrusted or compromised binaries.
For stricter isolation, opt in to the `docker` or `podman` execution backend
(`--backend docker --image node:22-alpine`), which enforces `--network=none`
for `safety.network: deny`, mounts only the case's temp workspace at
`/workspace`, and supports CPU/memory/PID limits. On the default `local`
backend, `safety.network: deny` remains advisory with a warning. In CI, pair
`--backend docker` with `safety.allowedCommands`, read-only workflow
`permissions: contents: read`, and no secrets on fork pull requests. See
[`docs/backends.md`](docs/backends.md) and [`docs/safety.md`](docs/safety.md).

## GitHub Action

**No Node.js setup required in GitHub Actions** — ideal for Rust, Go, Python, and other non-JS CLIs.

```yaml
- uses: actions/checkout@v4

- uses: chrisriv10/RecurSpec@v0.4.3
  with:
    config: recurspec.yml
```

Pin real workflows to an immutable release tag or commit SHA.

The step fails when actionable contracts fail (skipping `knownBroken`), emits
line-mapped annotations (capped at 10 errors), writes a Job Summary with
Mermaid recovery traces (capped under 1 MiB), and exposes `status`, `passed`,
`failed`, and `total` outputs plus optional JUnit/Markdown report files and
baseline/recovery-rate gating. See [`docs/github-action.md`](docs/github-action.md)
for inputs, artifacts, dry runs, filtering, and security notes.

## CI

```yaml
- run: pnpm install --frozen-lockfile
- run: pnpm exec recurspec test
```

Exit codes: `0` all pass (or only `knownBroken` / non-regressing failures), `1` actionable failure or threshold breach, `2` config or usage error.
JSON, JUnit, and Markdown (with Mermaid traces) cover CI and PR comments.

```bash
recurspec test [--case NAME] [--tag TAG] [--format human|json|junit|markdown] [--verbose] [--fail-fast] [--seed N] [--dry-run] [--baseline FILE] [--fail-on-regression] [--min-recovery-rate 0-100] [--backend local|docker|podman] [--image IMAGE] [--cpus N] [--memory SIZE] [--pids N]
recurspec validate [CONFIG]
recurspec init [--force] [--agent-skill]
recurspec explain <case> [--config PATH] [--graph]
recurspec discover [--write]
```

`--seed` records a finite number in the run summary. Empty or invalid seeds cause the CLI to exit with code `2`.

Programmatic API: `import { defineConfig, runRecurSpec } from "recurspec"` (plus `recurspec/vitest` and `recurspec/jest`).

## Limitations

- The default `local` backend isolates the filesystem (temp workspaces) but
  cannot enforce OS-level network sandboxing; `safety.network: deny` is
  advisory on `local` and enforced (`--network=none`) on the `docker` and
  `podman` backends (see [`docs/backends.md`](docs/backends.md)).
- Suite-level `beforeAll` / `afterAll` hooks run on the host even when a
  container backend is selected.
- Interactive TTY programs need scripted `stdin`; full PTY support is future work.
- Recovery quality depends on tools printing greppable advice; ambiguous or missing
  advice is reported, not guessed.

## Status

RecurSpec is early-stage software.
The configuration and public API may evolve before v1.0.

See `docs/` for configuration, extraction, safety, reporters, and discovery.

## License

[MIT](LICENSE)
