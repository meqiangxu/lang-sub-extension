import {ContextBuffer} from '../core/context-buffer';
import {
  applyLiveProviderUpdate,
  createTranslatorProvider,
} from '../core/provider-factory';
import {
  ProviderError,
  resolveChunkErrorAction,
  type TranslatorProvider,
} from '../core/translator-provider';
import {type AudioChunk, VadChunker} from '../core/vad-chunker';
import {encodeWavBase64} from '../core/wav-encoder';
import {API_CONFIG, AUDIO_CONFIG, createEmptyUsage} from '../shared/constants';
import type {ActionResponse, RuntimeMessage} from '../shared/messages';
import type {ExtensionSettings, SessionUsage} from '../shared/types';

interface QueuedChunk {
  seq: number;
  chunk: AudioChunk;
}

interface WorkletPcmMessage {
  type: 'PCM_FRAME';
  pcm: Float32Array;
  rms: number;
}

let isCapturing = false;
let activeTabId: number | null = null;
let currentSettings: ExtensionSettings | null = null;

let mediaStream: MediaStream | null = null;
let audioCtx: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let workletNode: AudioWorkletNode | null = null;

let vadChunker: VadChunker | null = null;
let contextBuffer = new ContextBuffer(API_CONFIG.MAX_CONTEXT_ITEMS);
let provider: TranslatorProvider | null = null;
const cachedOpenAIUnsupportedResponseFormatModels = new Set<string>();

function buildProviderFactoryOptions(): {
  timeoutMs: number;
  openaiUnsupportedResponseFormatModels: Set<string>;
  onOpenAIResponseFormatUnsupported: (modelId: string) => void;
} {
  return {
    timeoutMs: API_CONFIG.REQUEST_TIMEOUT_MS,
    openaiUnsupportedResponseFormatModels:
      cachedOpenAIUnsupportedResponseFormatModels,
    onOpenAIResponseFormatUnsupported: (modelId: string) => {
      cachedOpenAIUnsupportedResponseFormatModels.add(modelId);
      sendRuntimeMessageSafe({
        type: 'OPENAI_RESPONSE_FORMAT_UNSUPPORTED',
        modelId,
      });
    },
  };
}

let nextSeq = 0;
let lastRenderedSeq = 0;
let langEpoch = 0;
let pendingQueue: QueuedChunk[] = [];
let inFlightCount = 0;
const activeControllers = new Set<AbortController>();

let backoffStep = 0;
let consecutiveBadRequests = 0;
let rateLimitUntil = 0;
let backoffTimer: ReturnType<typeof setTimeout> | null = null;
let currentStatusBadge: string | undefined;
let usage: SessionUsage = createEmptyUsage();

function sendRuntimeMessageSafe(message: RuntimeMessage): void {
  chrome.runtime.sendMessage(message).catch(() => {
    // Ignore benign disconnect errors if SW or Popup is not listening
  });
}

function broadcastStatus(
  state: 'idle' | 'capturing' | 'error',
  options?: {errorMessage?: string; statusBadge?: string},
): void {
  sendRuntimeMessageSafe({
    type: 'STATUS_UPDATE',
    state,
    tabId: activeTabId ?? undefined,
    errorMessage: options?.errorMessage,
    statusBadge: options?.statusBadge,
    usage: {...usage},
  });
}

async function cleanupResources(): Promise<void> {
  isCapturing = false;

  if (backoffTimer !== null) {
    clearTimeout(backoffTimer);
    backoffTimer = null;
  }

  for (const controller of activeControllers) {
    controller.abort();
  }
  activeControllers.clear();
  pendingQueue = [];
  inFlightCount = 0;
  backoffStep = 0;
  consecutiveBadRequests = 0;
  rateLimitUntil = 0;
  currentStatusBadge = undefined;

  if (workletNode) {
    try {
      workletNode.port.postMessage({type: 'STOP'});
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    workletNode = null;
  }

  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    sourceNode = null;
  }

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.onended = null;
      track.stop();
    }
    mediaStream = null;
  }

  if (audioCtx) {
    try {
      await audioCtx.close();
    } catch {
      // Ignore close errors
    }
    audioCtx = null;
  }

  vadChunker?.reset();
  vadChunker = null;
  contextBuffer.clear();
  provider = null;
}

function enqueueChunk(chunk: AudioChunk): void {
  if (!isCapturing) return;
  nextSeq += 1;
  pendingQueue.push({seq: nextSeq, chunk});
  drainQueue();
}

function dropStaleQueuedChunks(nowMs: number): void {
  pendingQueue = pendingQueue.filter(
    item => nowMs - item.chunk.createdAt <= API_CONFIG.STALE_CHUNK_MS,
  );
}

function drainQueue(): void {
  if (!isCapturing || !provider || !currentSettings) return;

  const nowMs = Date.now();
  dropStaleQueuedChunks(nowMs);

  if (nowMs < rateLimitUntil) {
    if (backoffTimer === null) {
      const waitMs = Math.max(50, rateLimitUntil - nowMs);
      backoffTimer = setTimeout(() => {
        backoffTimer = null;
        drainQueue();
      }, waitMs);
    }
    return;
  }

  while (
    inFlightCount < API_CONFIG.MAX_CONCURRENCY &&
    pendingQueue.length > 0
  ) {
    const nextItem = pendingQueue.shift();
    if (!nextItem) break;
    if (Date.now() - nextItem.chunk.createdAt > API_CONFIG.STALE_CHUNK_MS) {
      continue;
    }
    inFlightCount += 1;
    void processChunk(nextItem);
  }
}

async function processChunk(item: QueuedChunk): Promise<void> {
  const activeProvider = provider;
  const settingsSnapshot = currentSettings;
  const tabIdSnapshot = activeTabId;
  const requestEpoch = langEpoch;

  if (
    !isCapturing ||
    !activeProvider ||
    !settingsSnapshot ||
    tabIdSnapshot === null
  ) {
    inFlightCount = Math.max(0, inFlightCount - 1);
    return;
  }

  const controller = new AbortController();
  activeControllers.add(controller);

  try {
    const audioDurationSec = item.chunk.durationMs / 1000;
    const audioBase64 = encodeWavBase64(
      item.chunk.samples,
      item.chunk.sampleRate,
    );
    const contextPrompt = contextBuffer.format(
      settingsSnapshot.sourceLang,
      settingsSnapshot.targetLang,
    );

    const result = await activeProvider.translateAudio({
      audioBase64,
      mimeType: 'audio/wav',
      audioDurationSec,
      sourceLang: settingsSnapshot.sourceLang,
      targetLang: settingsSnapshot.targetLang,
      contextPrompt: contextPrompt || undefined,
      signal: controller.signal,
    });

    if (!isCapturing) return;

    // Reset rate-limit backoff and bad-request streak upon successful response
    backoffStep = 0;
    consecutiveBadRequests = 0;
    const hadBadge = currentStatusBadge !== undefined;
    currentStatusBadge = undefined;

    // Accumulate live session usage
    usage = {
      audioSecondsSent: usage.audioSecondsSent + audioDurationSec,
      requestCount: usage.requestCount + 1,
      promptTokens: usage.promptTokens + result.usage.promptTokens,
      candidatesTokens: usage.candidatesTokens + result.usage.candidatesTokens,
      estimatedCostUsd: usage.estimatedCostUsd + result.usage.estimatedCostUsd,
    };

    broadcastStatus('capturing', {statusBadge: hadBadge ? '' : undefined});

    if (
      requestEpoch === langEpoch &&
      result.isSpeech &&
      (result.translatedText || result.sourceText)
    ) {
      // Out-of-order protection: discard older sequence responses so live subtitles never roll back
      if (item.seq > lastRenderedSeq) {
        lastRenderedSeq = item.seq;
        contextBuffer.push({
          sourceText: result.sourceText,
          translatedText: result.translatedText,
          detectedLang: result.detectedLang,
          isSpeech: true,
        });

        sendRuntimeMessageSafe({
          type: 'SUBTITLE_UPDATE',
          tabId: tabIdSnapshot,
          seq: item.seq,
          sourceText: result.sourceText,
          translatedText: result.translatedText,
          detectedLang: result.detectedLang,
          latencyMs: result.latencyMs,
        });
      }
    }
  } catch (err) {
    if (!isCapturing || requestEpoch !== langEpoch) return;

    if (err instanceof ProviderError) {
      const action = resolveChunkErrorAction(
        err,
        consecutiveBadRequests,
        API_CONFIG.MAX_CONSECUTIVE_BAD_REQUESTS,
      );

      if (action.type === 'stop') {
        const failedTabId = activeTabId;
        await cleanupResources();
        activeTabId = failedTabId;
        broadcastStatus('error', {
          errorMessage: action.errorMessage,
        });
        activeTabId = null;
        return;
      }

      if (action.type === 'backoff') {
        const delayMs = Math.min(
          API_CONFIG.BACKOFF_MAX_MS,
          API_CONFIG.BACKOFF_BASE_MS * Math.pow(2, backoffStep),
        );
        backoffStep = Math.min(backoffStep + 1, 2);
        rateLimitUntil = Date.now() + delayMs;
        dropStaleQueuedChunks(Date.now());
        currentStatusBadge = action.statusBadge;
        broadcastStatus('capturing', {statusBadge: currentStatusBadge});
        return;
      }

      consecutiveBadRequests = action.consecutiveBadRequests;
      if (action.statusBadge !== undefined) {
        currentStatusBadge = action.statusBadge;
        broadcastStatus('capturing', {statusBadge: currentStatusBadge});
      }

      // Timeout, 5xx, network, parse, or transient bad-request error: skip chunk and keep streaming
      console.warn(
        `[Lang Sub] Skipping chunk #${item.seq} (${err.code}): ${err.message}`,
      );
    } else {
      console.warn(`[Lang Sub] Unexpected chunk #${item.seq} error:`, err);
    }
  } finally {
    activeControllers.delete(controller);
    inFlightCount = Math.max(0, inFlightCount - 1);
    if (isCapturing) {
      drainQueue();
    }
  }
}

async function startCapture(
  tabId: number,
  streamId: string,
  settings: ExtensionSettings,
  openaiUnsupportedResponseFormatModels?: string[],
): Promise<ActionResponse> {
  await cleanupResources();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      } as unknown as MediaTrackConstraints,
      video: false,
    });

    const ctx = new AudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    // CRITICAL: Route captured tab audio back to speakers so playback is never muted
    source.connect(ctx.destination);

    await ctx.audioWorklet.addModule(
      chrome.runtime.getURL('audio-processor.worklet.js'),
    );
    // numberOfOutputs: 0 guarantees Chromium pulls process() while making echo/double-audio impossible
    const worklet = new AudioWorkletNode(ctx, 'audio-capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      processorOptions: {
        targetSampleRate: AUDIO_CONFIG.TARGET_SAMPLE_RATE,
        frameSamples: AUDIO_CONFIG.WORKLET_FRAME_SAMPLES,
      },
    });
    source.connect(worklet);

    mediaStream = stream;
    audioCtx = ctx;
    sourceNode = source;
    workletNode = worklet;

    activeTabId = tabId;
    currentSettings = {...settings, overlayPos: {...settings.overlayPos}};
    usage = createEmptyUsage();
    nextSeq = 0;
    lastRenderedSeq = 0;
    contextBuffer = new ContextBuffer(API_CONFIG.MAX_CONTEXT_ITEMS);
    vadChunker = new VadChunker({
      sampleRate: AUDIO_CONFIG.TARGET_SAMPLE_RATE,
      rmsThreshold: settings.vadThreshold,
    });
    cachedOpenAIUnsupportedResponseFormatModels.clear();
    for (const modelId of openaiUnsupportedResponseFormatModels ?? []) {
      const trimmed = modelId.trim();
      if (trimmed) {
        cachedOpenAIUnsupportedResponseFormatModels.add(trimmed);
      }
    }
    provider = createTranslatorProvider(
      settings,
      buildProviderFactoryOptions(),
    );
    isCapturing = true;

    worklet.port.onmessage = (event: MessageEvent<WorkletPcmMessage>) => {
      if (!isCapturing || !vadChunker) return;
      const msg = event.data;
      if (msg?.type !== 'PCM_FRAME' || !(msg.pcm instanceof Float32Array))
        return;
      const chunks = vadChunker.push(msg.pcm, msg.rms);
      for (const chunk of chunks) {
        enqueueChunk(chunk);
      }
    };

    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.onended = () => {
        if (!isCapturing) return;
        const endedTabId = activeTabId;
        void cleanupResources().then(() => {
          activeTabId = endedTabId;
          broadcastStatus('idle');
          activeTabId = null;
        });
      };
    }

    return {ok: true};
  } catch (err) {
    await cleanupResources();
    activeTabId = null;
    const message =
      err instanceof Error
        ? err.message
        : 'Failed to capture tab audio stream.';
    return {ok: false, error: message};
  }
}

async function stopCapture(): Promise<ActionResponse> {
  await cleanupResources();
  activeTabId = null;
  return {ok: true};
}

function updateLiveSettings(partial: Partial<ExtensionSettings>): void {
  if (!currentSettings) return;
  const prevSettings = currentSettings;
  const prevProviderType = prevSettings.providerType;
  const prevSourceLang = prevSettings.sourceLang;
  const prevTargetLang = prevSettings.targetLang;
  let nextSettings: ExtensionSettings = {
    ...prevSettings,
    ...partial,
    overlayPos: {
      ...prevSettings.overlayPos,
      ...(partial.overlayPos ?? {}),
    },
  };

  if (typeof partial.vadThreshold === 'number' && vadChunker) {
    vadChunker.setThreshold(partial.vadThreshold);
  }
  if (provider) {
    const result = applyLiveProviderUpdate(
      provider,
      prevProviderType,
      nextSettings,
      partial,
      buildProviderFactoryOptions(),
    );
    if (result.changed) {
      provider = result.provider;
      consecutiveBadRequests = 0;
    } else if (result.error) {
      console.warn(
        `[Lang Sub] Ignored invalid live provider update: ${result.error}`,
      );
      nextSettings = {
        ...nextSettings,
        providerType: prevSettings.providerType,
        apiKey: prevSettings.apiKey,
        modelId: prevSettings.modelId,
        openaiApiKey: prevSettings.openaiApiKey,
        openaiModelId: prevSettings.openaiModelId,
        customBaseUrl: prevSettings.customBaseUrl,
        customApiKey: prevSettings.customApiKey,
        customModelId: prevSettings.customModelId,
      };
    }
  }
  currentSettings = nextSettings;
  if (
    currentSettings.sourceLang !== prevSourceLang ||
    currentSettings.targetLang !== prevTargetLang
  ) {
    langEpoch += 1;
    contextBuffer.clear();
    for (const controller of activeControllers) {
      controller.abort();
    }
    activeControllers.clear();
  }
}

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === 'OFFSCREEN_START') {
      void startCapture(
        message.tabId,
        message.streamId,
        message.settings,
        message.openaiUnsupportedResponseFormatModels,
      ).then(sendResponse);
      return true;
    }

    if (message.type === 'OFFSCREEN_STOP') {
      void stopCapture().then(sendResponse);
      return true;
    }

    if (message.type === 'OFFSCREEN_UPDATE_SETTINGS') {
      updateLiveSettings(message.settings);
      sendResponse({ok: true} satisfies ActionResponse);
      return false;
    }

    return false;
  },
);
