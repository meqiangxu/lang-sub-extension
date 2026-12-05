---
description: Engineering guardrails, Google TypeScript Style (gts), MV3 bundle invariants, and PR workflow for lang-sub-extension.
---

# Repository Guidelines (`lang-sub-extension`)

## Code Style (Google TypeScript Style — `gts`)
- All `.ts` and `.mjs` files MUST comply with Google TypeScript Style (`gts`, configured in `eslint.config.mjs`, `.prettierrc.json`, and `.editorconfig`): 2-space indent, single quotes, trailing commas, `bracketSpacing: false`, `arrowParens: "avoid"`, and zero ESLint warnings.
- Run `npm run lint:fix` to auto-format changes, and verify `npm run lint` (`eslint --max-warnings=0 '**/*.ts' '**/*.mjs'`) exits 0 before committing.
- Keep `tsconfig.json` strict (`strict`, `allowUnreachableCode: false`, `allowUnusedLabels: false`, `noImplicitReturns`, `noFallthroughCasesInSwitch`).

## Build, Bundle & Test Invariants
- Before committing or opening a PR, run the full local gate:
  `npm run lint && npm run typecheck && npm test && npm run build`
- `dist/content.js` and `dist/audio-processor.worklet.js` MUST remain self-contained IIFE bundles with zero ESM `import`/`export` statements (enforced in `vite.config.ts` and `.github/workflows/ci.yml`).
- Never use `chrome.runtime` or `AudioWorklet` patterns that break `dist/` standalone loading; keep `TranslatorProvider` clean for future backends.

## Git, Tickets & Code Review
- `main` is protected by `CI / Test & Build`, `.github/CODEOWNERS` (`@meqiangxu`), and PR review rules. Never commit or push directly to `main`; always work on a topic branch (`feat/...`, `fix/...`, `chore/...`) and link tickets with `Closes #<issue>`.
- **No auto-merging**: Never auto-merge any PR to `main` right after opening it or right after CI turns green.
  - **PRs from `@meqiangxu` (repo owner)**: No GitHub approval is required, so the PR can be merged once `@meqiangxu` has had a chance to review it and explicitly confirms (or merges it on GitHub).
  - **PRs from other contributors**: An explicit GitHub PR Approval (`APPROVED`) from `@meqiangxu` (`CODEOWNERS`) is strictly required; never use `--admin` to bypass review.
- Do not bypass Husky `.husky/pre-commit` (`lint-staged` + `typecheck`) or `.husky/pre-push` (`lint` + `typecheck` + `test`) hooks.

## Security & Privacy
- Never commit API keys, tokens, or `.env` files.
- Keep Gemini API keys strictly in `chrome.storage.local` and authenticate via the `x-goog-api-key` header (never URL query parameters).
- Preserve minimal MV3 permissions (`tabCapture`, `offscreen`, `storage`, `activeTab`, `scripting`); do not request `<all_urls>`.
