---
description: Start a new task on a fresh branch, or reset to workspace-N when called with no description
argument-hint: [optional task description]
---

# /newTask

Work only in the **open Cursor workspace** (see `conventions/work-in-active-workspace.mdc` and `conventions/worktrees.mdc`). Do not create a sibling worktree unless the user explicitly asks.

User request / task sketch: $ARGUMENTS

**Stop and ask** whenever WIP disposition is unclear - never discard, stash, commit, or switch branches without an explicit choice for in-flight work.

## Mode selection

| `$ARGUMENTS` | Mode |
|--------------|------|
| Non-empty task description | **Start task** - WIP gate → sync → create `feat\|fix\|chore/<slug>` |
| Empty / whitespace only | **Reset idle** - WIP gate → return to `workspace-N` synced to latest `main` → ask what’s next |

Treat arguments as empty when the user only ran `/newTask` with no sketch.

---

## Shared: inspect WIP

Run from the workspace root. Remote is `origin` (`rallycash/sdks`).

**Fetch latest `main` before classifying outstanding commits.**

```bash
remote="origin"
git fetch origin main
git status -sb
git diff --stat
git diff --cached --stat
git branch --show-current
git rev-parse --show-toplevel
git remote -v
git log --oneline origin/main..HEAD
gh pr view --repo rallycash/sdks --json state,url,title,number,headRefName 2>/dev/null \
  || gh pr view "$(git branch --show-current)" --repo rallycash/sdks --json state,url,title,number,headRefName 2>/dev/null \
  || true
```

If the current branch has an associated PR that is **MERGED** (or **CLOSED** with the work already on `main`), treat `origin/main..HEAD` as **not** outstanding commit WIP.

### If WIP exists - stop and ask

If the tree is dirty **or** the branch has commits not on `main` that are **not** on an open PR **and not already merged/landed**, **do not** switch or reset yet.

Summarize, then offer: commit, stash, bring (start-task only), leave, discard (needs confirm), cancel.

---

## Resolve worktree root branch

Path `.../sdks-N/sdks` (or the current `.../sendy-N/sendy` checkout) → `workspace-N`. Never push, PR, or commit on `workspace-N`.

**Do not** `git checkout main` inside `sdks-N` when `main` may already be checked out in another worktree.

---

## Mode A - Reset idle (no task description)

```bash
git fetch origin main
git checkout workspace-N
git reset --hard origin/main
git branch --unset-upstream 2>/dev/null || true
```

Then ask: **What do you want to do next?**

---

## Mode B - Start task (has description)

```bash
git fetch origin main
git checkout workspace-N
git reset --hard origin/main
git checkout -b feat/short-slug
```

Reply with previous branch, new branch name, and a one-line restatement of the task.
