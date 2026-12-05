# Contributing to `lang-sub-extension`

Thank you for your interest in contributing! This repository uses **GitHub Issues**, **GitHub Projects**, and **Pull Request Code Review** to keep changes clean and reliable.

## Filing Tickets (Issues)

Before starting major work, please open a ticket using our structured templates:

- **Bug Report**: Include Chrome version, target video site, model ID, reproduction steps, and console errors.
- **Feature Request**: Describe the use case, proposed UX/API changes, and affected component.
- **Engineering Task**: Use for scoped refactors, tests, documentation, or roadmap items.

All new issues are tracked on the project's GitHub Project board.

## Local Development Setup

```bash
npm ci
npm run typecheck
npm test
npm run build
```

Load the generated `dist/` folder via `chrome://extensions` → **Developer mode** → **Load unpacked** to test changes live in Chrome.

## Pull Request & Code Review Workflow

1. Create a feature branch from `main` (e.g. `feat/korean-source-lang`, `fix/vad-hard-cut`).
2. Keep commits focused and write/update unit tests in `tests/` for core logic changes.
3. Verify locally before pushing:
   - `npm run typecheck` passes with 0 errors
   - `npm test` passes 100%
   - `npm run build` succeeds and produces standalone `dist/content.js` & `dist/audio-processor.worklet.js`
4. Open a Pull Request targeting `main` and fill out the PR checklist, linking the issue with `Closes #<issue-number>`.
5. Wait for **CI / Test & Build** to pass and review feedback from `@meqiangxu` (`.github/CODEOWNERS`).
6. Address all review comments before merging.
