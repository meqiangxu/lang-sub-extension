## Summary

<!-- Briefly describe what this PR changes and why. -->

## Linked Ticket

<!-- Link the GitHub Issue so it auto-closes on merge and updates the Project board -->
Closes #

## Type of Change

- [ ] Bug fix
- [ ] New feature / enhancement
- [ ] Refactor / chore / documentation
- [ ] Tests / CI

## Verification Checklist

- [ ] `npm run lint` (Google TypeScript Style `gts`) passes with 0 errors and 0 warnings
- [ ] `npm run typecheck` passes with 0 errors
- [ ] `npm test` passes all unit tests
- [ ] `npm run build` produces clean `dist/` with standalone `content.js` & `audio-processor.worklet.js`
- [ ] No API keys or secrets committed

### Manual Extension Checks (when UI / capture behavior changes)

- [ ] Unpacked `dist/` loads cleanly in `chrome://extensions` with zero errors
- [ ] Tab audio stays audible (no muting / no echo)
- [ ] Subtitles render properly in normal and fullscreen modes
- [ ] Closing captured tab cleans up Offscreen Document and resets Popup to Idle
