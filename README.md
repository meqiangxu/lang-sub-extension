# Live Video Subtitles (`lang-sub-extension`)

[![CI](https://github.com/meqiangxu/lang-sub-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/meqiangxu/lang-sub-extension/actions/workflows/ci.yml)
[![Code Style: Google](https://img.shields.io/badge/code%20style-google-blueviolet.svg)](https://github.com/google/gts)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4)

A **Chrome Desktop Extension (Manifest V3)** that captures audio from the active browser tab and renders real-time floating bilingual subtitles (**Auto-detect, Japanese, Korean, Spanish, French, German → Simplified Chinese / English**) powered by the **Google Gemini API (BYOK)**, the **OpenAI / ChatGPT API (BYOK)**, or a **locally deployed / known-host OpenAI-compatible model** (e.g., running on `localhost` or a home Mac mini over LAN / Tailscale).

No cloud proxy server required. Your API keys and endpoint settings stay strictly in local browser storage (`chrome.storage.local`).

---

## Features

- **One-Click Tab Audio Capture**: Captures live audio from YouTube, Niconico, Bilibili, TVer, Abema, or any standard HTML5 video tab while looping audio straight back to your speakers (zero muting, zero echo).
- **Zero-Drop Audio Pipeline**: `AudioWorklet` linear downsampling to 16kHz mono PCM + stateful RMS VAD (300ms pre-roll, 550ms hangover, 600ms transient click rejection, 6.5s low-energy hard-cut with 200ms overlap) + pure-JS WAV encoder.
- **Pluggable Cloud & Self-Hosted Translation**: Supports **Gemini Cloud API** (`x-goog-api-key` header auth, JSON Schema structured output, automatic `thinkingConfig` fallback), **OpenAI / ChatGPT API** (`Authorization: Bearer` header auth, Chat Completions `input_audio` WAV with `gpt-audio-mini` / `gpt-audio` / `gpt-4o-mini-audio-preview` / `gpt-4o-audio-preview`, automatic `response_format` fallback, and model-aware cost estimation), and **Local / Known-Host OpenAI-Compatible Endpoints** — automatically supporting both multimodal audio LLMs (`POST /chat/completions` with `input_audio`) and Whisper ASR servers (`POST /audio/transcriptions` & `/audio/translations`, e.g., MLX Whisper / `whisper.cpp`), with `GET /models` discovery, optional Bearer token, and `$0.00` self-hosted cost tracking.
- **Fullscreen-Ready Shadow DOM Overlay**: Style-isolated floating pill with bilingual / translation-only modes, drag-to-reposition, hover controls (`A-` / `A+` / mode / hide), 8s silence auto-fade, `Alt+S` toggle, and automatic `fullscreenchange` re-parenting.
- **Built-In Usage & Cost Meter**: Tracks live session and monthly audio duration, token counts, and estimated USD cost against a \$10/month reference budget (showing `$0.00 (Self-hosted)` for local/known-host endpoints).
- **Privacy-First Minimal Permissions**: Uses `activeTab` + `scripting` on demand and `optional_host_permissions` (requesting single-origin access only when you use `https://api.openai.com/*` or your configured local/known host) instead of requesting `<all_urls>`.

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
- One of:
  - A **Google AI Studio Gemini API Key**
  - An **OpenAI API Key** (with access to audio chat models such as `gpt-audio-mini` or `gpt-audio`)
  - A **local / LAN OpenAI-compatible audio-capable model server** supporting `input_audio` on `/chat/completions` (e.g., `llama.cpp`, MLX, or vLLM running Qwen2.5-Omni / Gemma 3n on `localhost` or a home Mac mini)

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
4. Open a video tab, click the **Live Video Subtitles** toolbar icon, choose **Gemini API** (paste your API key), **OpenAI / ChatGPT API** (paste your `sk-...` API key, pick `gpt-audio-mini` or another audio model, and click **Test** / **Refresh** or **Start** to grant single-origin access to `api.openai.com`), or **Local / Known Host** (enter your endpoint Base URL such as `http://localhost:8080/v1` or `http://macmini.local:8080/v1`, click **Refresh** / **Test** to grant single-origin access, load models, and verify audio input), choose your Source & Target languages, and click **Start Live Subtitles**.

### Controls & Shortcuts

- **`Alt+S`** (`Option+S` on macOS): Toggle subtitle visibility without stopping capture.
- **Drag overlay**: Reposition subtitles anywhere on screen (saved automatically).
- **Hover overlay**: Quick `A-` / `A+` font size, bilingual/translation-only toggle, and hide button.

---

## Self-Hosted / Known-Host Model Requirements

When using the **Local / Known Host (OpenAI-compatible)** provider (e.g., on `localhost` or a home Mac mini over LAN / Tailscale), your server and model should meet the following contract:

### 1. Network, URL & Auth
- **Base URL**: Must be a valid `http://` or `https://` URL without query parameters, fragments, or embedded credentials (e.g., `http://localhost:8080/v1`, `http://macmini.local:8080/v1`, or `https://<host>.<tailnet>.ts.net/v1`).
- **Reachable bind address**: For remote/LAN/Tailscale hosts, bind your server to `0.0.0.0` (not `127.0.0.1`).
- **Permissions**: Chrome prompts on demand for single-origin access (`optional_host_permissions`) when you click **Test**, **Refresh**, or **Start Live Subtitles**. If you upgraded an unpacked extension, click **Reload (↻)** in `chrome://extensions` so Chrome loads the updated `manifest.json`.
- **Optional Bearer Token**: If configured, sent via `Authorization: Bearer <token>`. Use HTTPS (e.g., `tailscale serve`) when sending a token to a non-localhost host.

### 2. Supported API Modes

The extension fetches `GET <baseUrl>/models` (accepting OpenAI `{data: [{id}]}` or Ollama `{models: [{model}]}`) and **always prefers Mode A** first, automatically falling back to **Mode B** only if `/chat/completions` is not implemented (`404`/`405`/`501`).

- **Mode A (Recommended — full multi-language translation): `POST <baseUrl>/chat/completions`**
  - Must accept `messages[].content` containing `{type: "text", text: "..."}` and `{type: "input_audio", input_audio: {data: "<base64>", format: "wav"}}` (16kHz mono PCM WAV).
  - Must return a JSON object matching the system prompt:
    ```json
    {
      "is_speech": true,
      "source_text": "Original transcript",
      "translated_text": "Translated subtitle",
      "detected_lang": "ja"
    }
    ```
    (`detected_lang` is required as an ISO 639-1 code when Source Language is `auto`; return `is_speech: false` with empty strings when there is no speech. If your server rejects `response_format: {type: "json_object"}`, the extension retries without it and caches the fallback.)
  - **Recommended deployments**:
    - **Native multimodal audio LLM**: e.g., Qwen2.5-Omni or Gemma 3n served via vLLM, `llama.cpp`, or MLX.
    - **Unified Whisper + LLM gateway (recommended for Apple Silicon / Mac mini)**: A single `/v1/chat/completions` endpoint that transcribes `input_audio` with `mlx-whisper` (e.g., `whisper-large-v3-turbo`) and forwards the transcript to a local text LLM (e.g., Ollama `qwen3.5:9b`) for high-quality ZH/EN subtitle translation.
  - _Note_: Text-only Ollama/LM Studio endpoints do **not** accept `input_audio` directly and require an audio-capable server or unified gateway.

- **Mode B (Fallback — Whisper-only ASR servers): `POST <baseUrl>/audio/transcriptions`**
  - Sends `multipart/form-data` (`file` WAV, `model`, `response_format=verbose_json` with automatic `json` fallback, `temperature=0`, and optional `language`).
  - When Target Language is **English (`EN`)**, also calls `POST <baseUrl>/audio/translations` for bilingual output. When Target Language is **Simplified Chinese (`ZH`)**, displays live original-language transcription only (Whisper does not natively translate into Chinese).

### 3. Latency, Thinking Models & Silence Handling
- **Latency budget**: Request timeout is **12s**, max concurrency is **2**, and queued chunks older than **10s** are dropped to keep subtitles real-time. Aim for **≤ 2–3s per 2–6.5s audio chunk**.
- **Disable thinking/reasoning**: For reasoning-capable models (e.g., Qwen3 / Qwen3.5), disable thinking on the server (e.g., `think: false` for native Ollama or `reasoning_effort: "none"` on OpenAI-compatible endpoints) to avoid multi-second latency spikes.
- **Background music / silence**: The extension filters silence via RMS VAD, but loud music or SFX can still trigger chunks. Configure your model/gateway to return `is_speech: false` on non-speech (for Whisper, disable `condition_on_previous_text` and filter high `no_speech_prob` segments).

---

## Cost Reference

### Gemini Flash Paid Tier
- Audio input: ~\$3.00 / 1M tokens (~\$0.005 / min at ~32 tokens/sec)
- Real-world dialogue cost: ~\$0.35 – \$0.50 / hour (lower with VAD silence skipping)

### OpenAI / ChatGPT API (Audio Chat Models)
- `gpt-audio-mini`: \$10.00 / 1M audio input tokens (~\$0.006 / min at ~10 tokens/sec), \$0.60 / 1M text input, \$2.40 / 1M text output
- `gpt-audio`: \$32.00 / 1M audio input tokens, \$2.50 / 1M text input, \$10.00 / 1M text output
- `gpt-4o-mini-audio-preview`: \$10.00 / 1M audio input tokens, \$0.15 / 1M text input, \$0.60 / 1M text output
- `gpt-4o-audio-preview`: \$40.00 / 1M audio input tokens, \$2.50 / 1M text input, \$10.00 / 1M text output

---

## Project Structure

```text
lang-sub-extension/
├── manifest.json                 # Chrome MV3 manifest
├── public/icons/                 # Extension PNG icons (16, 48, 128)
├── src/
│   ├── shared/                   # Types, constants, RuntimeMessage contracts, storage helpers
│   ├── core/                     # WAV encoder, VAD chunker, ContextBuffer, TranslatorProviders (Gemini, OpenAI & OpenAI-compatible)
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
