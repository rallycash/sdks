# GitHub Actions for Rally Cash SDKs

Do not put real secret values in this file.

## Checks (`workflows/ci.yml`)

Runs on every PR and on pushes to `main`:

| Job | Script |
|-----|--------|
| Typecheck | `yarn typecheck` |
| Lint | `yarn lint:errors` |
| Test | `yarn test` |

Biome lint in CI uses `--diagnostic-level=error` (same as Chance). Warnings do not fail the job. Local `yarn lint` still reports warnings.

## AI review / fix / merge / checks (Claude)

Same opt-in pattern and secret names as Chance.

| Workflow | Trigger | Variable gate |
|----------|---------|---------------|
| `ai-review.yml` | PR body or comment `@claude review` | `AI_REVIEW_ENABLED=true` |
| `ai-fix.yml` | Comment `@claude fix` | `AI_FIX_ENABLED=true` |
| `ai-merge.yml` | Comment `@claude merge` | `AI_MERGE_ENABLED=true` |
| `ai-checks.yml` | Comment `@claude checks` | `AI_CHECKS_ENABLED=true` |

| Secret | Purpose |
|--------|---------|
| `ANTHROPIC_API_KEY` | Claude Code action |
| `FORK_PUSH_PAT` | Optional; required for `@claude fix` on fork PRs |

| Variable | Purpose |
|----------|---------|
| `AI_REVIEW_ENABLED` / `AI_FIX_ENABLED` / `AI_MERGE_ENABLED` / `AI_CHECKS_ENABLED` | Opt-in gates (`true`) |
| `AI_REVIEW_MODEL` | Optional model override (default `sonnet`) |
