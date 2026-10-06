# AGENTS.md

Rally Cash public SDKs monorepo. GitHub: `rallycash/sdks`. Packages live in `packages/*`. The swap client publishes as `@rallycash/sendor`. Hosts depend on `@rallycash/sendor` and import `from "@rallycash/sendor"`.

- **Yarn** from Corepack. No npm. No `package-lock.json`. Root scripts use `yarn workspaces foreach`.
- **Inject on init.** Every public package takes config on construction (`new Sendor({ ... })`) or explicit args. Never `process.env` in `packages/**` runtime source.
- **Numbered slots:** `~/Code/sdks/sdks-N/sdks`. This checkout may still live at `~/Code/sendy/sendy-3/sendy` until the folder is moved. Do not steal another slot’s primary path. `workspace-N` is local-only.
- **PRs:** `git` + `gh`, emoji conventional titles. Label `sdks -> <title> #<number>`. Never merge unless asked. Claude review: `@claude review` on the first line of the PR body when requested.
- **CI:** Checks run `yarn typecheck`, `yarn lint:errors` (Biome, errors only), and `yarn test`. Optional Claude workflows are gated by `AI_*_ENABLED` vars. See `.github/actions.md`.
- Host apps (Chance, Rally) own env loading. This repo is libraries only.
