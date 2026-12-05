---
name: github-pr-workflow
description: >-
  Use when filing tickets in GitHub Project #1, creating branches, opening pull requests,
  monitoring GitHub Actions CI checks, or merging PRs in meqiangxu/lang-sub-extension.
---

# GitHub Tickets, Project #1 & PR Workflow

## 1. Environment Pre-checks
- When adding `node` or `gh` to `PATH` in a shell command, put `export PATH="..."` on its own line (an inline `PATH=... cmd1 && cmd2` prefix only applies to `cmd1`).
- If `gh auth` is required in a non-interactive shell, prevent stdin prompt hangs with:
  `GH_PROMPT_DISABLED=1 GH_BROWSER=true gh auth login -h github.com -p https -w -s repo,workflow,project,read:org`

## 2. Filing Tickets & Adding to Project #1 (`JP Video Live Subtitles Roadmap`)
1. Create the issue with domain labels (`bug`, `enhancement`, `task`, `audio-pipeline`, `gemini-api`, `overlay-ui`, `popup-ui`, `priority: high|medium`):
   ```bash
   ISSUE_URL=$(gh issue create --repo meqiangxu/lang-sub-extension --title "<title>" --body "<body>" --label "<label>")
   ```
2. Add it to Project #1 (`owner: meqiangxu`) and set `Status`, `Priority`, and `Area` using `gh project item-add`, `gh project field-list 1 --owner meqiangxu --format json`, and `gh project item-edit`.

## 3. Branch, Verification & PR Creation
1. Branch from `main`: `git checkout -b <type>/<short-slug>` (`feat/`, `fix/`, `chore/`).
2. Run the full verification gate before pushing (also enforced by `.husky/pre-push`):
   ```bash
   npm run lint && npm run typecheck && npm test && npm run build
   ```
3. Push the branch and open a PR targeting `main` (reference `Closes #<issue>`):
   ```bash
   git push -u origin <branch>
   gh pr create --base main --head <branch> --title "<title>" --body "<body>"
   ```

## 4. Watching CI & Waiting for LGTM / Approval
- GitHub Actions takes a few seconds to register check runs after `gh pr create`; calling `gh pr checks --watch` immediately may fail with `no checks reported`. Wait for `gh run list --branch <branch> --limit 1` to show a run (or sleep ~5s) before running:
  ```bash
  gh pr checks <pr-number> --watch --interval 5
  ```
- Confirm `CI / Test & Build` passes (`npm run lint`, `typecheck`, `test`, `build`, and standalone IIFE verification).
- **Stop and request review**: Never directly merge any PR to `main` (not even the repo owner's or an agent-created PR). Share the PR link and summary, and wait for either:
  1. An explicit GitHub PR Approval (`reviewDecision == "APPROVED"`), **or**
  2. An explicit **LGTM** / merge confirmation from the user.
- Only after receiving explicit approval / LGTM, merge via:
  ```bash
  gh pr merge <pr-number> --squash --delete-branch
  ```
  (Only pass `--admin` if the user explicitly gave LGTM on a single-maintainer PR where GitHub disallows self-approval.)
