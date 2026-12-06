# Technical Specification: Real-Time Online Video Subtitle Chrome Extension (Multi-Language → ZH/EN)

> **Document Purpose**: Self-contained implementation specification intended to be handed directly to Antigravity (or an engineering agent) to scaffold, implement, and verify the Chrome Extension MVP end-to-end.

---

## 1. Product Overview & MVP Scope

### 1.1 Problem Statement
When watching online videos in non-Chinese/non-English languages without subtitles (e.g., Japanese streams, YouTube, Niconico, Bilibili, TVer, Abema, news clips), viewers cannot follow spoken dialogue in real time.

### 1.2 MVP Goals
- **Platform**: Chrome Desktop Extension (**Manifest V3**).
- **Source Language**: Auto-detect (`auto`, default) plus explicit presets (`ja`, `ko`, `es`, `fr`, `de`) configured via `SOURCE_LANG_CONFIG` so additional source languages can be added via config without structural changes.
- **Target Languages**: Simplified Chinese (`zh-CN`, default) and English (`en`).
- **Auth / Billing Model**: **BYOK (Bring Your Own Key)** — user supplies their own Google AI Studio **Gemini API Key**, stored locally in `chrome.storage.local`. Zero backend server required.
- **Core UX**:
  - One-click start/stop capturing audio from the current active browser tab.
  - Non-blocking floating subtitle bar overlaid on the page, supporting **bilingual mode** (original + translation) or **translation-only mode**.
  - Works seamlessly in **fullscreen video mode**.
  - Built-in local usage/cost tracker to help users monitor their Google AI Pro (\$10/month) or free-tier Gemini API budget.

### 1.3 Non-Goals (Out of Scope for MVP)
- iOS / mobile Safari support.
- Bypassing hardware DRM (e.g., Widevine L1 on Netflix/Disney+ where `tabCapture` audio is restricted by Chrome).
- Exporting `.srt` subtitle files or pre-downloading entire videos.
- Multi-provider backends (OpenAI/Deepgram/local Whisper) — keep the `TranslatorProvider` interface clean so these can be added in v2, but only implement `GeminiProvider` in MVP.

---

## 2. System Architecture

### 2.1 High-Level Data Flow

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

### 2.2 Component Responsibilities

| Component | Runtime Context | Responsibilities |
| :--- | :--- | :--- |
| **Popup (`popup.html` / `popup.ts`)** | Extension Popup | Configure API Key, model ID, target language, display mode, VAD sensitivity; trigger Start/Stop on active tab; display live status & session cost estimate. |
| **Service Worker (`background.ts`)** | MV3 Service Worker | Orchestrate lifecycle; manage `chrome.offscreen` creation/teardown; persist active session state in `chrome.storage.session`; inject `content.js` into target tab; route messages between Offscreen and Content Script; cleanup on `tabs.onRemoved`. |
| **Offscreen Document (`offscreen.html` / `offscreen.ts`)** | Hidden DOM Document | Acquire `MediaStream` via `getUserMedia` using `streamId`; loop audio back to `AudioContext.destination` so playback is not muted; host `AudioWorklet` VAD & WAV chunker; call Gemini API with sliding text context & concurrency control; report subtitles and usage stats. |
| **Audio Processor (`audio-processor.worklet.ts`)** | `AudioWorkletGlobalScope` | Downsample incoming audio stream to 16kHz mono Float32; compute frame RMS energy; stream PCM frames to `offscreen.ts` via `MessagePort`. |
| **Content Script (`content.ts`)** | Target Web Page (Isolated World) | Render draggable, customizable subtitle overlay inside a closed/open **Shadow DOM**; handle `fullscreenchange` re-parenting; support keyboard shortcut (`Alt+S`) to toggle visibility. |

---

## 3. Core Technical Design

### 3.1 Tab Audio Capture & Playback Loopback (Critical MV3 Pattern)

1. **Triggering `tabCapture`**:
   - Must be initiated by a user gesture (clicking "Start" in the Popup grants `activeTab` for the current tab).
   - Call `chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })` from the Popup (or Service Worker immediately upon Popup action) to obtain `streamId`.
2. **Creating Offscreen Document**:
   - Check `chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })` before calling `chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Capture and transcribe tab audio for real-time subtitles.' })`.
3. **Acquiring Audio & Preserving Playback**:
   - In `offscreen.ts`, call `navigator.mediaDevices.getUserMedia` with:
     ```ts
     const stream = await navigator.mediaDevices.getUserMedia({
       audio: {
         mandatory: {
           chromeMediaSource: 'tab',
           chromeMediaSourceId: streamId,
         },
       } as MediaTrackConstraints,
       video: false,
     });
     ```
   - **CRITICAL**: `tabCapture` mutes the tab's audible output by default. Immediately route the stream back to speakers:
     ```ts
     const audioCtx = new AudioContext();
     const source = audioCtx.createMediaStreamSource(stream);
     source.connect(audioCtx.destination);
     ```
   - Simultaneously connect `source` to the `AudioWorkletNode` (do **not** connect the worklet output to `audioCtx.destination` to avoid echo/double audio).

### 3.2 Audio Pipeline: AudioWorklet + VAD + Pure-JS WAV Chunking

> **Why PCM + WAV instead of `MediaRecorder` (`audio/webm`)?**
> `MediaRecorder` with `timeslice` only writes the EBML container header in the first chunk; subsequent chunks are invalid standalone files unless you stop/restart `MediaRecorder` per utterance (which drops speech between restarts). Capturing raw PCM via `AudioWorklet` and encoding each VAD-segmented utterance into a 16kHz 16-bit mono WAV in memory guarantees **zero dropped audio**, **valid standalone audio per request**, and **compact payload size** (~160 KB raw / ~213 KB base64 per 5s).

#### Audio & VAD Parameters (Configurable Defaults)
- **Target Sample Rate**: `16000` Hz, Mono, 16-bit signed linear PCM (`audio/wav`).
- **Downsampling**: Linear interpolation from `audioCtx.sampleRate` (typically 48kHz or 44.1kHz) to 16kHz inside the worklet or offscreen buffer.
- **Pre-roll Ring Buffer**: `300 ms` (4,800 samples at 16kHz) prepended when speech onset is detected, preventing clipped first syllables.
- **Speech Onset Threshold**: Configurable RMS threshold (default `0.012`, adjustable in settings for quiet/noisy videos).
- **Silence Hangover (End-of-Utterance)**: `550 ms` of continuous silence after speech triggers chunk flush.
- **Min Chunk Duration**: `600 ms` (discard shorter transient clicks/pops without calling API).
- **Max Chunk Duration (Hard Cut)**: `6500 ms` — if a speaker talks continuously without pausing, flush at 6.5s (ideally picking the lowest-energy 100ms window in the last 1.0s as the cut point) and keep a `200 ms` overlap for the next chunk so subtitles keep flowing smoothly.

#### Pure-JS WAV Encoder (`src/core/wav-encoder.ts`)
- Takes `Float32Array` (16kHz mono, clamped `[-1, 1]`), converts to `Int16Array`, prepends standard 44-byte RIFF/WAVE PCM header, and base64-encodes the resulting `ArrayBuffer` without stack overflow (chunked `String.fromCharCode` loop).

### 3.3 Gemini API Integration (`src/core/gemini-provider.ts`)

#### Endpoint & Auth
- **URL**: `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`
- **Headers**:
  - `Content-Type: application/json`
  - `x-goog-api-key: ${apiKey}` (preferred over `?key=` query param to avoid accidental URL logging).
- **Model Selection**:
  - Default preset: `gemini-3-flash-preview` (configurable dropdown + free-text custom model input + "Fetch Available Models" button hitting `GET /v1beta/models` so the user can switch to any newer Flash model without code edits).

#### Request Payload Design
Use **Structured Output (`responseMimeType: "application/json"`)** and **Sliding Text Context** (last 4 subtitle pairs as text only — **never** resend prior audio turns, keeping token cost strictly linear):

```json
{
  "systemInstruction": {
    "parts": [
      {
        "text": "You are a real-time subtitle translator for Japanese online videos.\nTranscribe the spoken Japanese audio accurately and translate it into natural, idiomatic Simplified Chinese (or target language).\nRules:\n1. Use the provided recent subtitle context ONLY to resolve pronouns, names, and split sentences; do NOT repeat previous sentences.\n2. If the audio contains only background music, silence, sound effects, or unintelligible noise with no spoken Japanese, return is_speech: false and empty strings.\n3. Keep subtitles concise and readable for video viewing (no explanations, no markdown, no notes)."
      }
    ]
  },
  "contents": [
    {
      "role": "user",
      "parts": [
        {
          "text": "Recent context (for continuity only, do not re-translate):\n- [JA] 昨日の配信見た？ -> [ZH] 你看昨天的直播了吗？\n\nNow transcribe and translate the attached Japanese audio clip into Simplified Chinese:"
        },
        {
          "inlineData": {
            "mimeType": "audio/wav",
            "data": "<BASE64_WAV_DATA>"
          }
        }
      ]
    }
  ],
  "generationConfig": {
    "temperature": 0.2,
    "responseMimeType": "application/json",
    "responseSchema": {
      "type": "OBJECT",
      "properties": {
        "is_speech": { "type": "BOOLEAN" },
        "source_text": { "type": "STRING" },
        "translated_text": { "type": "STRING" }
      },
      "required": ["is_speech", "source_text", "translated_text"]
    },
    "thinkingConfig": {
      "thinkingBudget": 0
    }
  }
}
```

> **Compatibility Fallback**: If a user selects a model that rejects `thinkingConfig` with HTTP `400`, automatically retry once without `thinkingConfig` and cache that capability flag for the session.

#### Concurrency, Ordering & Error Handling
- **Sequence ID (`seq`)**: Increment monotonically for every audio chunk emitted by VAD.
- **In-flight Queue**: Allow up to `maxConcurrency = 2` parallel API calls so a brief latency spike on chunk N does not block chunk N+1.
- **Out-of-order Protection**: Track `lastRenderedSeq`. If a response arrives with `seq < lastRenderedSeq`, discard it (or append to history log without overwriting newer live subtitle).
- **Rate Limit / Error Handling**:
  - `401` / `403`: Immediately stop capture, show clear "Invalid API Key or Permission Denied" error banner in Popup & overlay.
  - `429`: Exponential backoff (2s → 4s → 8s), drop queued stale audio chunks older than 10s, display subtle "Rate limited, retrying..." status badge.
  - Network/5xx timeout (`AbortController` timeout = `12s`): Skip stale chunk and continue seamlessly.

### 3.4 Subtitle Overlay UI (`src/content/overlay.ts`)

- **Isolation**: Mount a single `<div id="lang-sub-ext-root">` hosting a Shadow DOM (`attachShadow({ mode: 'open' })`) so target page CSS cannot break subtitle styling.
- **Fullscreen Compatibility**:
  - Listen to `document.addEventListener('fullscreenchange', updateHostParent)` (and `webkitfullscreenchange`).
  - Helper `updateHostParent()`:
    ```ts
    const targetParent = document.fullscreenElement || document.documentElement;
    if (host.parentElement !== targetParent) {
      targetParent.appendChild(host);
    }
    ```
  - Apply `z-index: 2147483647` and `position: fixed`.
- **Visual & Interactive Features**:
  - Semi-transparent dark pill background (`rgba(12, 12, 16, 0.78)` with subtle `backdrop-filter: blur(6px)`), crisp text shadow for readability.
  - Display modes:
    - **Bilingual (default)**: Translation (larger, bright white, e.g. `22px`) + source-language original (smaller, muted light gray, e.g. `14px`) stacked cleanly.
    - **Translation Only**: Single clean translated block.
  - **Auto-fade**: Fade out or dim subtitle after `8 seconds` of silence so it doesn't linger over silent scenes.
  - **Drag to Reposition**: Pointer events (`pointerdown`/`pointermove`/`pointerup`) on the subtitle container; store normalized `{ xPercent, yPercent }` in `chrome.storage.local`.
  - **Quick Hover Controls**: Small unobtrusive bar on hover for font size (`A-`/`A+`), mode toggle (`中`/`日+中`), and hide (`×`).
  - **Hotkey**: `Alt+S` toggles subtitle visibility without stopping capture.

---

## 4. Chrome Extension Manifest & Message Protocol

### 4.1 `manifest.json` (Minimal Permissions)

```json
{
  "manifest_version": 3,
  "name": "Live Video Subtitles",
  "version": "0.2.0",
  "description": "Real-time multi-language video subtitles powered by Gemini API (BYOK).",
  "permissions": [
    "tabCapture",
    "offscreen",
    "storage",
    "activeTab",
    "scripting"
  ],
  "host_permissions": [
    "https://generativelanguage.googleapis.com/*"
  ],
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "action": {
    "default_popup": "popup.html",
    "default_title": "Live Video Subtitles"
  }
}
```

> **Privacy Win**: Using `activeTab` + `chrome.scripting.executeScript` avoids requesting invasive `<all_urls>` host permissions. `content.js` is injected into the active tab only when the user clicks "Start", with an idempotency guard (`window.__LANG_SUB_EXT_LOADED__`).

### 4.2 Typed Message Contracts (`src/shared/messages.ts`)

```ts
export type TargetLang = 'zh-CN' | 'en';
export type DisplayMode = 'bilingual' | 'translation-only';

export interface ExtensionSettings {
  apiKey: string;
  modelId: string;              // default: 'gemini-3-flash-preview'
  sourceLang: 'ja';             // extensible in future
  targetLang: TargetLang;       // default: 'zh-CN'
  displayMode: DisplayMode;     // default: 'bilingual'
  fontSize: number;             // default: 22 (px)
  bgOpacity: number;            // default: 0.78
  vadThreshold: number;         // default: 0.012
  overlayPos: { xPercent: number; yPercent: number }; // default: { 50, 88 }
}

export interface SessionUsage {
  audioSecondsSent: number;
  requestCount: number;
  promptTokens: number;         // from Gemini usageMetadata
  candidatesTokens: number;     // from Gemini usageMetadata
  estimatedCostUsd: number;     // computed from audio/text token rates
}

export type RuntimeMessage =
  // Popup -> SW
  | { type: 'START_CAPTURE'; tabId: number; streamId: string }
  | { type: 'STOP_CAPTURE' }
  | { type: 'GET_STATUS' }
  | { type: 'SETTINGS_UPDATED'; settings: Partial<ExtensionSettings> }
  // SW -> Offscreen
  | { type: 'OFFSCREEN_START'; tabId: number; streamId: string; settings: ExtensionSettings }
  | { type: 'OFFSCREEN_STOP' }
  | { type: 'OFFSCREEN_UPDATE_SETTINGS'; settings: Partial<ExtensionSettings> }
  // Offscreen -> SW -> Content / Popup
  | { type: 'SUBTITLE_UPDATE'; tabId: number; seq: number; sourceText: string; translatedText: string; latencyMs: number }
  | { type: 'STATUS_UPDATE'; state: 'idle' | 'capturing' | 'error'; tabId?: number; errorMessage?: string; usage?: SessionUsage };
```

---

## 5. Project Structure & Build Toolchain

### 5.1 Tech Stack
- **Language**: TypeScript (strict mode)
- **Bundler**: **Vite** with explicit multi-entry build (`rollupOptions.input` + custom tiny post-build script or `vite-plugin-static-copy` to copy `manifest.json` and build standalone IIFE bundles for `content.js` and `audio-processor.worklet.js`).
  - *Important*: `content.js` and `audio-processor.worklet.js` should be bundled as **self-contained single files** (no external ESM chunk imports) so `chrome.scripting.executeScript` and `audioWorklet.addModule()` work cleanly without `web_accessible_resources` chunk-path issues.
- **UI**: Vanilla TypeScript + clean CSS (zero React/framework bloat for a fast, tiny extension bundle).
- **Testing**: **Vitest** for unit tests.

### 5.2 Directory Layout

```text
lang-sub-extension/
├── manifest.json
├── package.json
├── tsconfig.json
├── vite.config.ts
├── public/
│   └── icons/                    # 16, 48, 128 PNG icons
├── src/
│   ├── shared/
│   │   ├── types.ts              # Settings, SubtitleItem, SessionUsage
│   │   ├── messages.ts           # RuntimeMessage discriminated union
│   │   ├── storage.ts            # chrome.storage.local & session helpers
│   │   └── constants.ts          # Default settings, pricing constants
│   ├── core/
│   │   ├── wav-encoder.ts        # Float32 PCM -> 16kHz 16-bit mono WAV + base64
│   │   ├── vad-chunker.ts        # Stateful VAD + pre-roll + hangover + hard-cut
│   │   ├── context-buffer.ts     # Sliding window of recent N subtitle pairs
│   │   └── gemini-provider.ts    # TranslatorProvider interface + Gemini REST client
│   ├── background/
│   │   └── background.ts         # MV3 Service Worker lifecycle & message router
│   ├── offscreen/
│   │   ├── offscreen.html
│   │   ├── offscreen.ts          # tabCapture MediaStream, loopback, worklet bridge, API queue
│   │   └── audio-processor.worklet.ts
│   ├── content/
│   │   ├── content.ts            # Idempotent entry + message listener
│   │   └── overlay.ts            # Shadow DOM UI, dragging, fullscreen re-parenting
│   └── popup/
│       ├── popup.html
│       ├── popup.css
│       └── popup.ts              # Settings form, Start/Stop, Model fetcher, Cost meter
└── tests/
    ├── wav-encoder.test.ts
    ├── vad-chunker.test.ts
    ├── context-buffer.test.ts
    └── gemini-provider.test.ts
```

---

## 6. Cost & Budget Estimation (For Usage Meter)

The Popup should display a live **Session & Monthly Usage Estimate** using `usageMetadata` returned by Gemini API (falling back to audio duration × ~32 tokens/sec if absent):
- **Reference Rates (Gemini Flash Paid Tier)**:
  - Audio Input: \$3.00 / 1M tokens (~\$0.005 / min)
  - Text Input: \$0.75 / 1M tokens
  - Text Output: \$4.50 / 1M tokens
- **Expected Real-World Cost**: ~\$0.35 – \$0.50 / hour of continuous dialogue (even lower with VAD silence skipping).
- A Google AI Pro subscription's \$10/month Google Cloud credit covers roughly **20–30 hours/month** of subtitled viewing.

---

## 7. Implementation Milestones (Step-by-Step Plan for Antigravity)

1. **Scaffold & Build Pipeline**: Initialize `package.json`, `tsconfig.json`, Vite config producing `dist/` ready to load via `chrome://extensions` → "Load unpacked". Verify `content.js` and `audio-processor.worklet.js` are self-contained bundles.
2. **Core Modules + Unit Tests**: Implement `wav-encoder.ts`, `vad-chunker.ts`, `context-buffer.ts`, and `gemini-provider.ts` with full Vitest unit test coverage.
3. **Audio Capture & Lifecycle**: Implement `background.ts`, `offscreen.ts`, and `audio-processor.worklet.ts` (including speaker loopback, `tabs.onRemoved` cleanup, and `chrome.storage.session` state persistence).
4. **Overlay UI**: Implement `content.ts` + `overlay.ts` with Shadow DOM, bilingual styling, drag-to-move, auto-fade, `Alt+S` toggle, and `fullscreenchange` re-parenting.
5. **Popup UI**: Implement `popup.html/css/ts` with API Key validation/test button, model preset + custom input + "Refresh Models" fetcher, target language/mode/font controls, VAD slider, and usage meter.
6. **Build & Verification**: Run `npm test` and `npm run build`, fix any TypeScript or bundle issues, and verify against the E2E checklist below.

---

## 8. Verification & Acceptance Checklist

### Automated Unit Tests (`npm test`)
- [ ] **WAV Encoder**: Output has valid `RIFF`/`WAVE`/`fmt `/`data` headers, exact byte length (`44 + samples * 2`), correct 16kHz mono sample rate metadata, and clean base64 encoding for 6.5s+ buffers without call-stack errors.
- [ ] **VAD Chunker**:
  - Ignores pure silence and sub-600ms clicks.
  - Prepends 300ms pre-roll on speech onset.
  - Emits chunk after 550ms silence hangover.
  - Forces clean hard-cut at 6.5s for continuous speech without dropping subsequent samples.
- [ ] **Context Buffer**: Caps at max N items, formats cleanly, ignores `is_speech: false`.
- [ ] **Gemini Provider**: Properly parses valid JSON, falls back gracefully on `thinkingConfig` 400 error, handles 401/429/timeout errors cleanly, and extracts `usageMetadata`.

### Manual E2E Verification (Unpacked Extension in Chrome)
- [ ] Load `dist/` in `chrome://extensions` with zero manifest/console errors.
- [ ] Open a foreign-language YouTube video without subtitles → click extension → enter Gemini API Key → click **Start**.
- [ ] **Audio Check**: Video audio remains clearly audible through speakers (no muting, no echo/double sound).
- [ ] **Subtitle Check**: Bilingual subtitles appear within ~2–4s of speech and update smoothly as video plays.
- [ ] **Fullscreen Check**: Enter video fullscreen → subtitles remain visible and draggable; exit fullscreen → subtitles return cleanly.
- [ ] **Cleanup Check**: Close the tab while capturing → Offscreen Document terminates cleanly and Popup resets to Idle on next open.
- [ ] **Usage Meter Check**: Session audio duration & estimated USD cost increment accurately in Popup.
