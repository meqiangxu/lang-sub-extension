# Live Video Subtitles (`lang-sub-extension`)

[![CI](https://github.com/meqiangxu/lang-sub-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/meqiangxu/lang-sub-extension/actions/workflows/ci.yml)
[![Code Style: Google](https://img.shields.io/badge/code%20style-google-blueviolet.svg)](https://github.com/google/gts)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4)

A **Chrome Desktop Extension (Manifest V3)** that captures audio from the active browser tab and renders real-time floating bilingual subtitles (**Auto-detect, Japanese, Korean, Spanish, French, German → Simplified Chinese / English**) powered by the **Google Gemini API (BYOK)** or a **locally deployed / known-host OpenAI-compatible model** (e.g., running on `localhost` or a home Mac mini over LAN / Tailscale).

No cloud proxy server required. Your API keys and endpoint settings stay strictly in local browser storage (`chrome.storage.local`).

---

## Features

- **One-Click Tab Audio Capture**: Captures live audio from YouTube, Niconico, Bilibili, TVer, Abema, or any standard HTML5 video tab while looping audio straight back to your speakers (zero muting, zero echo).
- **Zero-Drop Audio Pipeline**: `AudioWorklet` linear downsampling to 16kHz mono PCM + stateful RMS VAD (300ms pre-roll, 550ms hangover, 600ms transient click rejection, 6.5s low-energy hard-cut with 200ms overlap) + pure-JS WAV encoder.
- **Structured Gemini & Self-Hosted Translation**: Supports **Gemini Cloud API** (`x-goog-api-key` header auth, JSON Schema structured output, automatic `thinkingConfig` fallback), **single-stage multimodal audio LLMs** (`POST /chat/completions` with `input_audio`), **Whisper ASR servers** (`POST /audio/transcriptions` & `/audio/translations`, e.g. MLX Whisper / `whisper.cpp`), and an optional **two-stage Whisper ASR → Translation LLM pipeline** (e.g. MLX Whisper + Ollama `qwen3.5:9b` with thinking disabled via `think: false` & `reasoning_effort: "none"`), with `$0.00` self-hosted cost tracking.
- **Fullscreen-Ready Shadow DOM Overlay**: Style-isolated floating pill with bilingual / translation-only modes, drag-to-reposition, hover controls (`A-` / `A+` / mode / hide), 8s silence auto-fade, `Alt+S` toggle, and automatic `fullscreenchange` re-parenting.
- **Built-In Usage & Cost Meter**: Tracks live session and monthly audio duration, token counts, and estimated USD cost against a \$10/month reference budget (showing `$0.00 (Self-hosted)` for local/known-host endpoints).
- **Privacy-First Minimal Permissions**: Uses `activeTab` + `scripting` on demand and `optional_host_permissions` (requesting single-origin access only for your configured local or known host) instead of requesting `<all_urls>`.

---

## Architecture

```mermaid
flowchart LR
    Popup["Popup UI (Settings & Start/Stop)"] -->|"1. User click + getMediaStreamId"| SW["Background Service Worker"]
    SW -->|"2. Ensure Offscreen & forward streamId"| Offscreen["Offscreen Document"]
    Offscreen -->|"3. getUserMedia (tab audio)"| Worklet["AudioWorklet + VAD + 16kHz WAV Encoder"]
    Offscreen -->|"Loopback to speakers (prevent mute)"| Speakers["AudioContext.destination"]
    Worklet -->|"4. Speech WAV chunk (base64) + recent context"| Gemini["Gemini REST API (generateContent)"]
    Gemini -->|"5. Structured JSON {source_text, translated_text, is_speech}"| Offscreen
    Offscreen -->|"6. SUBTITLE_UPDATE (via SW)"| Content["Content Script (Shadow DOM Overlay)"]
```

See [tech_spec.md](tech_spec.md) for the full architecture and design specification.

---

## Quick Start

### Prerequisites

- **Node.js** 20+ (22 LTS recommended)
- **Google Chrome** Desktop
- Either a **Google AI Studio Gemini API Key** _or_ a **local / LAN OpenAI-compatible audio-capable model server** supporting `input_audio` on `/chat/completions` (e.g., `llama.cpp`, MLX, or vLLM running Qwen2.5-Omni / Gemma 3n on `localhost` or a home Mac mini)

### Build & Load Unpacked

```bash
# 1. Install dependencies
npm ci

# 2. Check Google TypeScript Style (gts)
npm run lint

# 3. Run unit tests
npm test

# 4. Typecheck and build production bundle into dist/
npm run build
```

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `dist/` directory.
4. Open a video tab, click the **Live Video Subtitles** toolbar icon, choose **Gemini API** (paste your API key) or **Local / Known Host** (enter your endpoint Base URL such as `http://localhost:8080/v1` or `http://macmini.local:8080/v1`, click **Refresh** / **Test** to grant single-origin access, load models, and verify audio input), choose your Source & Target languages, and click **Start Live Subtitles**.

### Controls & Shortcuts

- **`Alt+S`** (`Option+S` on macOS): Toggle subtitle visibility without stopping capture.
- **Drag overlay**: Reposition subtitles anywhere on screen (saved automatically).
- **Hover overlay**: Quick `A-` / `A+` font size, bilingual/translation-only toggle, and hide button.

---

## Cost Reference (Gemini Flash Paid Tier)

- Audio input: ~\$3.00 / 1M tokens (~\$0.005 / min at ~32 tokens/sec)
- Real-world dialogue cost: ~\$0.35 – \$0.50 / hour (lower with VAD silence skipping)

---

## Project Structure

```text
lang-sub-extension/
├── manifest.json                 # Chrome MV3 manifest
├── public/icons/                 # Extension PNG icons (16, 48, 128)
├── src/
│   ├── shared/                   # Types, constants, RuntimeMessage contracts, storage helpers
│   ├── core/                     # WAV encoder, VAD chunker, ContextBuffer, GeminiProvider
│   ├── background/               # MV3 Service Worker lifecycle & message routing
│   ├── offscreen/                # tabCapture loopback, AudioWorklet, API queue
│   ├── content/                  # Idempotent content script & Shadow DOM overlay
│   └── popup/                    # Settings, model fetcher, Start/Stop, usage meter
└── tests/                        # Vitest unit tests for core modules
```

---

## Contributing & Issue Tracking

We manage bugs, feature requests, and roadmap tasks with **GitHub Issues** and **GitHub Projects**.

- Found a bug or have a feature idea? [Open an Issue](https://github.com/meqiangxu/lang-sub-extension/issues/new/choose).
- Want to submit a PR? Read [CONTRIBUTING.md](CONTRIBUTING.md) first — all PRs run automated CI checks (`typecheck`, `test`, `build`) and go through code review.

---

## License

[MIT](LICENSE) © 2026 Qiang Xu
