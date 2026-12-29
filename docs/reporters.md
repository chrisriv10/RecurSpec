# Reporters

## Human terminal (default)

`recurspec test` prints one line per case with the recovery chain
(`deploy -> acme init -> deploy`), hop count, and duration, plus a summary with
the recovery rate, median/max hops, and grouped failure counts.
Honours `NO_COLOR=1`; `--verbose` adds the recovery trace and, when available,
the ranked recovery candidates with the reason each was selected, rejected, or
left unexecuted.

Exit codes: `0` all pass (or only `knownBroken` / non-regressing baseline failures), `1` actionable contract failure, regression, or `--min-recovery-rate` breach, `2` config/usage error.

Every case-level outcome (blocked or ambiguous recovery, `UNBOUND_PLACEHOLDER`,
`USER_ACTION_REQUIRED`, loops, timeouts, verification failures, missing executables)
reports truthfully; only configuration problems, unreadable files, invalid
`--baseline`, `--min-recovery-rate`, or `--seed` flags, and CLI misuse report as exit `2`.

## JSON (`--format json`)

Stable, versioned (`{"version": 1, "summary": {}, "cases": []}`) machine output.
With `--seed 42`, the report includes `"seed": 42` in `summary`.
Each case keeps its exact status plus `originalCommand`, `initialFailure`,
`extractedAdvice`, `recoverySteps`, `verification`, `trace`, and `warnings`.
When recovery advice was evaluated, the case also carries an additive
`decision` object (`kind`, optional `evidence`, optional `ambiguity_reason` on
ambiguous selections only, and ranked `candidates` with both `reason` and
deterministic `rank_reason` entries such as `"hint-colon, stderr line 7; ..."`).
Additional additive fields include `source` (`{ file, line }` for YAML configs),
`unboundPlaceholders` (on `UNBOUND_PLACEHOLDER`), `knownBroken` / `knownBrokenReason`,
`summary.knownBrokenFailed`, `summary.unexpectedPasses`, and `baseline` (when
`--baseline` is passed).
Grouped advice includes `group: { id, relation, evidence, index, size }`;
`relation` is `sequence` or `alternative`.

## JUnit (`--format junit`)

Valid JUnit XML for GitHub Actions, GitLab, Jenkins, and CircleCI.
Failing recovery contracts become failed test cases with the status,
completion mode (`retry`, `goal`, `custom`), executed recovery chain in
execution order, recovery decision, `Ambiguity:` rationale when present,
rejected candidates, verification failures, and initial output in the failure
body. All fields are XML-escaped and secret-masked.

## Markdown (`--format markdown`) & Mermaid graphs

A result table for PR comments (also reused verbatim by the GitHub Action Job
Summary). Ambiguous rows include candidate commands and
`ambiguity_reason` (falling back to `evidence` when unset). Unbound placeholder
and user-action-required cases include their missing tokens or rationale:

```markdown
## RecurSpec

| Result | Case | Recovery |
|---|---|---|
| PASS | Missing config | `deploy -> init -> deploy` |
```

For failed or multi-hop cases with trace data, Markdown appends collapsible
`<details>` blocks containing a sanitized, single-pass-escaped `flowchart LR`
Mermaid recovery trace (capped at `450` edges, safely below GitHub's 500-edge
limit) plus fenced `initialFailure.stderr` and execution path snippets.

To inspect the planned flow of a single case without running it, run:

```bash
recurspec explain <case> --graph
```

## Baseline comparison & thresholds

```bash
recurspec test --baseline prev.json --fail-on-regression
recurspec test --min-recovery-rate 80
```

`--baseline <file>` diffs results against a prior `--format json` report
(`regressions`, `resolved`, `unchangedFailures`, `newCases`, `removedCases`).
`--fail-on-regression` requires `--baseline` and fails exit `1` only on new
non-`knownBroken` regressions or newly added failing cases. `--min-recovery-rate`
accepts `0–100` and fails exit `1` when `recoveryRate` falls below the threshold.
