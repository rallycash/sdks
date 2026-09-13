#!/usr/bin/env bash
# Post or finalize Claude workflow progress comments (spinner + job link).
# Usage:
#   claude-progress-comment.sh post <pr_number> <heading> <detail>
#   PROGRESS_COMMENT_ID=... JOB_STATUS=... CLAUDE_STEP_OUTCOME=... TASK_LABEL=... \
#     [REQUESTED_BY=...] claude-progress-comment.sh finalize
set -euo pipefail

SPINNER='<img src="https://github.com/user-attachments/assets/5ac382c7-e004-429b-8e35-7feb3e8f9c6f" width="14px" height="14px" style="vertical-align: middle; margin-left: 4px;" />'
WORKING_MARKER='Claude Code is working'

job_run_link() {
  printf '[View job run](%s/%s/actions/runs/%s)' \
    "${GITHUB_SERVER_URL}" "${GITHUB_REPOSITORY}" "${GITHUB_RUN_ID}"
}

is_in_progress_comment() {
  local body="$1"
  [[ "$body" == *"$WORKING_MARKER"* ]]
}

finalize_reason() {
  local job_status="${JOB_STATUS:-unknown}"
  local claude_outcome="${CLAUDE_STEP_OUTCOME:-unknown}"

  if [[ "$job_status" == "cancelled" || "$claude_outcome" == "cancelled" ]]; then
    echo "The workflow was cancelled before Claude could finish (often because a newer run started on this PR)."
    return
  fi

  if [[ "$claude_outcome" == "skipped" ]]; then
    echo "The workflow failed during setup before the Claude step could run. Check earlier steps in the job log."
    return
  fi

  if [[ "$claude_outcome" == "failure" ]]; then
    echo "The Claude step failed. Check the Claude step in the job log for errors."
    return
  fi

  if [[ "$job_status" == "failure" ]]; then
    echo "The workflow failed after the Claude step started. Check the job log for errors."
    return
  fi

  echo "The workflow reported success but Claude did not update this comment with a summary. Check the PR for commits, inline review comments, or the job log."
}

cmd="${1:?command required: post or finalize}"
shift

case "$cmd" in
  post)
    pr_number="${1:?PR number required}"
    heading="${2:?heading required}"
    detail="${3:?detail required}"
    body="$(cat <<EOF
${WORKING_MARKER}… ${SPINNER}

**${heading}**

${detail}

$(job_run_link)
EOF
)"
    gh api "repos/${GITHUB_REPOSITORY}/issues/${pr_number}/comments" -f body="$body" --jq .id
    ;;
  finalize)
    comment_id="${PROGRESS_COMMENT_ID:?PROGRESS_COMMENT_ID required}"
    task_label="${TASK_LABEL:?TASK_LABEL required}"
    requested_by="${REQUESTED_BY:-}"

    current_body="$(gh api "repos/${GITHUB_REPOSITORY}/issues/comments/${comment_id}" --jq .body)"

    if ! is_in_progress_comment "$current_body"; then
      echo "Progress comment already finalized - skipping."
      exit 0
    fi

    reason="$(finalize_reason)"
    if [[ -n "$requested_by" ]]; then
      reason="@${requested_by} - ${reason}"
    fi

    if [[ "${JOB_STATUS:-}" == "success" && "${CLAUDE_STEP_OUTCOME:-}" == "success" ]]; then
      heading="Claude finished ${task_label} (summary incomplete)"
    elif [[ "${JOB_STATUS:-}" == "cancelled" || "${CLAUDE_STEP_OUTCOME:-}" == "cancelled" ]]; then
      heading="Claude stopped: ${task_label} cancelled"
    else
      heading="Claude stopped: ${task_label}"
    fi

    body="$(cat <<EOF
**${heading}** - $(job_run_link)

---

${reason}
EOF
)"
    gh api -X PATCH "repos/${GITHUB_REPOSITORY}/issues/comments/${comment_id}" -f body="$body"
    ;;
  *)
    echo "Unknown command: $cmd (expected post or finalize)" >&2
    exit 1
    ;;
esac
