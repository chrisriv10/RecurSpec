# Safety

RecurSpec executes commands that failing tools suggest. The security model is:
**when uncertain, refuse execution and report why. False negatives beat unsafe execution.**

## Layers

1. **Workspace isolation** - every case runs in its own temporary directory.
   Fixtures are copied in; the source tree is never modified. Path traversal
   (`../`, absolute paths, drive roots) in workspace operations is rejected.
2. **No shell by default** - commands run directly via `execa` without `shell: true`.
   Chaining (`&&`, `||`, `;`), pipes, redirection, and command substitution are
   blocked unless explicitly opted in.
3. **Deny/allow lists** - `safety.deniedCommands` plus a built-in never-allow set
   (`sudo`, `su`, `shutdown`, `reboot`, `mkfs`, `dd`, ...). `safety.allowedCommands`
   restricts execution to a known set; per-case `recovery.allowCommands` /
   `recovery.denyCommands` refine it further.
4. **Dangerous patterns** - `curl ... | sh`, `Invoke-Expression`, `rm -rf /`,
   and parent-traversal deletes are rejected with an explanation.
5. **Placeholder substitution before safety checks** - `recovery.placeholders`
   values are substituted single-pass **before** command safety and path checks
   run, so bound `<branch>` tokens no longer trigger redirection errors while
   hostile placeholder values (`&&`, `$(...)`, `../`, blocked binaries) are
   still caught and blocked as `BLOCKED_RECOVERY`. Remaining unbound `<token>`
   or `{token}` placeholders abort cleanly as `UNBOUND_PLACEHOLDER` by default.
6. **Linear-time ANSI stripping & Mermaid/annotation escaping** - diagnostic
   normalization strips ANSI escape sequences in a single linear $O(n)$ pass
   (zero backtracking/ReDoS risk), Mermaid labels use single-pass entity
   escaping with `%%` neutralization and a 450-edge cap, and GitHub Action
   annotations sanitize workflow-command shapes via `sanitizeForLog`.

Violations produce `BLOCKED_RECOVERY` with the reason - never silent execution.

## Network policy

`safety.network: allow | warn | deny` is exposed in configuration. The `local` backend
cannot enforce OS-level network isolation portably, so `deny` emits an advisory warning.
When running on the `docker` or `podman` backend (`backend.runtime: docker | podman`),
`safety.network: deny` is **enforced** with `--network=none` and no advisory warning is
emitted. See [backends.md](backends.md) for container portability, resource limits,
SELinux notes, and the full threat model (including that `beforeAll`/`afterAll` run on
the host).

## Environment hygiene

Child processes inherit only `PATH` (plus Windows system variables) on the `local`
backend, configured defaults, explicit `inheritEnv` entries, and case `env` (container
backends exclude host OS passthrough vars; see [backends.md](backends.md)). Secrets
listed in `secrets` (including values introduced via `mutate.envSet`) are masked as
`***` across stored output, `extractedAdvice`, `decision`, `verification`,
`safetyEvaluations`, `trace`, `warnings`, `failureDetail`, `blockedReason`, and
`error` before any reporter renders them.
