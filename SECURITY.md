# Security Policy

## API Key & Privacy Model

- **Local-only key storage**: Your Gemini API Key is stored exclusively in `chrome.storage.local` on your device and is never transmitted to any third-party backend.
- **Header authentication**: Requests send your key via the `x-goog-api-key` HTTP header rather than URL query parameters to avoid accidental URL logging.
- **Minimal permissions**: The extension uses `activeTab` and on-demand `scripting` injection rather than requesting `<all_urls>`.

## Reporting a Vulnerability

If you discover a security vulnerability (such as API key leakage, XSS in the overlay/popup, or unsafe permission expansion), please **do not** disclose it in a public issue before coordination.

Instead, report it via [GitHub Security Advisories](https://github.com/meqiangxu/lang-sub-extension/security/advisories/new) or contact `@meqiangxu` directly with reproduction details.
