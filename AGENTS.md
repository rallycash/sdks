# AGENTS.md

Rally Cash public SDKs monorepo. GitHub: `rallycash/sdks`. Packages live in `packages/*`. The swap client publishes as `@rallycash/sendor`. Hosts depend on `@rallycash/sendor` and import `from "@rallycash/sendor"`.

- **Yarn** from Corepack. No npm. No `package-lock.json`. Root scripts use `yarn workspaces foreach`.
- **Inject on init.** Every public package takes config on construction (`new Sendor({ ... })`) or explicit args. Never `process.env` in `packages/**` runtime source.
- **Worktrees:** Keep a dedicated local checkout per task. Do not reuse another window's primary worktree. A local `workspace-N` branch is a placeholder (never push, never PR, never commit on it).
- **PRs:** `git` + `gh`, emoji conventional titles. Label `sdks -> <title> #<number>`. Never merge unless asked. Claude review: `@claude review` on the first line of the PR body when requested.
- **CI:** Checks run `yarn typecheck`, `yarn lint:errors` (Biome, errors only), and `yarn test`. Optional Claude workflows are gated by `AI_*_ENABLED` vars and, for comment triggers, by `OWNER` / `MEMBER` / `COLLABORATOR` author association. See `.github/actions.md`.
- Host apps own env loading. This repo is libraries only.
