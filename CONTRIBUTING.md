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
npm run lint
npm run typecheck
npm test
npm run build
```

This repository enforces the official **Google TypeScript Style (`gts`)** via ESLint + Prettier (`eslint.config.mjs`, `.prettierrc.json`, `.editorconfig`).

- Run `npm run lint` to verify style compliance (0 errors, 0 warnings).
- Run `npm run lint:fix` to auto-format and fix style issues.
- Husky git hooks (`pre-commit` via `lint-staged` and `pre-push`) automatically check Google style, types, and unit tests before commits and pushes.

Load the generated `dist/` folder via `chrome://extensions` → **Developer mode** → **Load unpacked** to test changes live in Chrome.

## Pull Request & Code Review Workflow

1. Create a feature branch from `main` (e.g. `feat/korean-source-lang`, `fix/vad-hard-cut`).
2. Keep commits focused and write/update unit tests in `tests/` for core logic changes.
3. Verify locally before pushing:
   - `npm run lint` (Google TypeScript Style `gts`) passes with 0 errors and 0 warnings
   - `npm run typecheck` passes with 0 errors
   - `npm test` passes 100%
   - `npm run build` succeeds and produces standalone `dist/content.js` & `dist/audio-processor.worklet.js`
4. Open a Pull Request targeting `main` and fill out the PR checklist, linking the issue with `Closes #<issue-number>`.
5. Wait for **CI / Test & Build** to pass and review feedback from `@meqiangxu` (`.github/CODEOWNERS`).
6. Address all review comments before merging.
