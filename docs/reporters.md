# Reporters

## Human terminal (default)

`recurspec test` prints one line per case with the recovery chain
(`deploy -> acme init -> deploy`), hop count, and duration, plus a summary with
the recovery rate, median/max hops, and grouped failure counts.
Honours `NO_COLOR=1`; `--verbose` adds the recovery trace and, when available,
the ranked recovery candidates with the reason each was selected, rejected, or
left unexecuted.

Exit codes: `0` all pass, `1` one or more failed, `2` config/usage error.

Every case-level outcome (blocked or ambiguous recovery, loops, timeouts,
verification failures, missing executables) reports as exit `1`; only
configuration problems, unreadable files, and CLI misuse report as exit `2`.

## JSON (`--format json`)

Stable, versioned (`{"version": 1, "summary": {}, "cases": []}`) machine output.
Each case keeps its exact status plus `originalCommand`, `initialFailure`,
`extractedAdvice`, `recoverySteps`, `verification`, `trace`, and `warnings`.
When recovery advice was evaluated, the case also carries an additive
`decision` object (`kind`, optional `evidence`, optional `ambiguity_reason` on
ambiguous selections only, and ranked `candidates` with both `reason` and
deterministic `rank_reason` entries such as `"hint-colon, stderr line 7; ..."`).
Grouped advice includes `group: { id, relation, evidence, index, size }`;
`relation` is `sequence` or `alternative`.

## JUnit (`--format junit`)

Valid JUnit XML for GitHub Actions, GitLab, Jenkins, and CircleCI.
Failing recovery contracts become failed test cases with the status,
completion mode (`retry`, `goal`, `custom`), executed recovery chain in
execution order, recovery decision, `Ambiguity:` rationale when present,
rejected candidates, verification failures, and initial output in the failure
body. All fields are XML-escaped and secret-masked.

## Markdown (`--format markdown`)

A result table for PR comments (also reused verbatim by the GitHub Action Job
Summary). Ambiguous rows include candidate commands and
`ambiguity_reason` (falling back to `evidence` when unset):

```markdown
## RecurSpec

| Result | Case | Recovery |
|---|---|---|
| PASS | Missing config | `deploy -> init -> deploy` |
```
