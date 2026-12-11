import {
  getOptionalPermissionBaseUrl,
  hasProviderSettingChanges,
  omitProviderSettings,
  validateProviderSettings,
} from '../core/provider-factory';
import {createEmptyUsage, createIdleSessionState} from '../shared/constants';
import {
  hasOriginPermission,
  validateEndpointBaseUrl,
} from '../shared/endpoint-url';
import type {
  ActionResponse,
  RuntimeMessage,
  StatusResponse,
} from '../shared/messages';
import {
  addMonthlyUsageDelta,
  loadMonthlyUsage,
  loadOpenAIUnsupportedResponseFormatModels,
  loadSessionState,
  loadSettings,
  recordOpenAIUnsupportedResponseFormatModel,
  resetSessionState,
  saveSessionState,
  saveSettings,
} from '../shared/storage';
import type {
  ExtensionSettings,
  SessionState,
  SessionUsage,
} from '../shared/types';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';

// Serialize storage read-modify-write sequences so concurrent STATUS_UPDATEs never race
let stateQueue: Promise<void> = Promise.resolve();

function enqueueStateTask<T>(task: () => Promise<T>): Promise<T> {
  const next = stateQueue.then(task, task);
  stateQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function hasOffscreenDocument(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) {
    return;
  }
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: 'Capture and transcribe tab audio for real-time subtitles.',
  });
}

async function closeOffscreenDocument(): Promise<void> {
  if (!(await hasOffscreenDocument())) {
    return;
  }
  try {
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_STOP',
    } satisfies RuntimeMessage);
  } catch {
    // Offscreen document may already be closing
  }
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // Ignore if already closed
  }
}

async function sendToTabSafe(
  tabId: number | undefined,
  message: RuntimeMessage,
): Promise<void> {
  if (tabId === undefined) return;
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // Tab may have closed or navigated away
  }
}

function computeUsageDelta(
  prev: SessionUsage,
  next: SessionUsage,
): SessionUsage {
  return {
    audioSecondsSent: Math.max(
      0,
      next.audioSecondsSent - prev.audioSecondsSent,
    ),
    requestCount: Math.max(0, next.requestCount - prev.requestCount),
    promptTokens: Math.max(0, next.promptTokens - prev.promptTokens),
    candidatesTokens: Math.max(
      0,
      next.candidatesTokens - prev.candidatesTokens,
    ),
    estimatedCostUsd: Math.max(
      0,
      next.estimatedCostUsd - prev.estimatedCostUsd,
    ),
  };
}

async function stopCaptureInternal(notifyTab = true): Promise<void> {
  const prevSession = await loadSessionState();
  await closeOffscreenDocument();
  const idle = await resetSessionState();

  if (notifyTab && prevSession.tabId !== undefined) {
    await sendToTabSafe(prevSession.tabId, {
      type: 'STATUS_UPDATE',
      state: 'idle',
      tabId: prevSession.tabId,
      usage: idle.usage,
    });
  }
}

async function handleStartCapture(
  tabId: number,
  streamId: string,
): Promise<ActionResponse> {
  return enqueueStateTask(async () => {
    const settings = await loadSettings();
    const validation = validateProviderSettings(settings);
    if (!validation.ok) {
      return {
        ok: false,
        error: validation.error,
      };
    }

    const permissionBaseUrl = getOptionalPermissionBaseUrl(settings);
    if (permissionBaseUrl) {
      const permitted = await hasOriginPermission(permissionBaseUrl);
      if (!permitted) {
        const urlCheck = validateEndpointBaseUrl(permissionBaseUrl);
        const originLabel = urlCheck.ok
          ? urlCheck.originPattern
          : permissionBaseUrl;
        return {
          ok: false,
          error: `Host permission is required for ${originLabel}. Click Start or Test in the popup to grant access.`,
        };
      }
    }

    const existing = await loadSessionState();
    if (existing.state === 'capturing') {
      await stopCaptureInternal(existing.tabId !== tabId);
    }

    // Inject idempotent content script into the active tab
    try {
      await chrome.scripting.executeScript({
        target: {tabId},
        files: ['content.js'],
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Cannot inject subtitles into this page (restricted Chrome page).';
      return {ok: false, error: msg};
    }

    // Sync display preferences to overlay immediately
    await sendToTabSafe(tabId, {
      type: 'SETTINGS_UPDATED',
      settings,
    });

    try {
      await ensureOffscreenDocument();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to create Offscreen Document.';
      return {ok: false, error: msg};
    }

    const initialUsage = createEmptyUsage();
    const capturingSession: SessionState = {
      state: 'capturing',
      tabId,
      usage: initialUsage,
    };
    await saveSessionState(capturingSession);

    const openaiUnsupportedResponseFormatModels =
      await loadOpenAIUnsupportedResponseFormatModels();

    let offscreenRes: ActionResponse | undefined;
    try {
      offscreenRes = (await chrome.runtime.sendMessage({
        type: 'OFFSCREEN_START',
        tabId,
        streamId,
        settings,
        openaiUnsupportedResponseFormatModels,
      } satisfies RuntimeMessage)) as ActionResponse | undefined;
    } catch (err) {
      await closeOffscreenDocument();
      await resetSessionState();
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to communicate with audio worker.';
      return {ok: false, error: msg};
    }

    if (!offscreenRes?.ok) {
      await closeOffscreenDocument();
      await resetSessionState();
      return {
        ok: false,
        error: offscreenRes?.error ?? 'Failed to start tab audio capture.',
      };
    }

    await sendToTabSafe(tabId, {
      type: 'STATUS_UPDATE',
      state: 'capturing',
      tabId,
      usage: initialUsage,
    });

    return {ok: true};
  });
}

async function handleStopCapture(): Promise<ActionResponse> {
  return enqueueStateTask(async () => {
    await stopCaptureInternal(true);
    return {ok: true};
  });
}

async function handleGetStatus(): Promise<StatusResponse> {
  return enqueueStateTask(async () => {
    let session = await loadSessionState();

    // Self-heal session state if tab or offscreen document disappeared while SW was idle
    if (session.state === 'capturing') {
      const offscreenAlive = await hasOffscreenDocument();
      let tabAlive = false;
      if (session.tabId !== undefined) {
        try {
          await chrome.tabs.get(session.tabId);
          tabAlive = true;
        } catch {
          tabAlive = false;
        }
      }

      if (!offscreenAlive || !tabAlive) {
        await closeOffscreenDocument();
        session = await resetSessionState();
      }
    }

    const monthlyUsage = await loadMonthlyUsage();
    return {session, monthlyUsage};
  });
}

async function handleSettingsUpdated(
  partial: Partial<ExtensionSettings>,
  senderTabId?: number,
): Promise<ActionResponse> {
  return enqueueStateTask(async () => {
    const updated = await saveSettings(partial);
    const session = await loadSessionState();

    if (session.state === 'capturing') {
      let offscreenPartial: Partial<ExtensionSettings> = partial;
      if (hasProviderSettingChanges(partial)) {
        const validation = validateProviderSettings(updated);
        let permitted = true;
        const permissionBaseUrl = getOptionalPermissionBaseUrl(updated);
        if (validation.ok && permissionBaseUrl) {
          permitted = await hasOriginPermission(permissionBaseUrl);
        }
        if (!validation.ok || !permitted) {
          // Never swap/mutate the active provider to an invalid or unpermitted endpoint mid-capture
          offscreenPartial = omitProviderSettings(partial);
        }
      }

      if (
        Object.keys(offscreenPartial).length > 0 &&
        (await hasOffscreenDocument())
      ) {
        chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_UPDATE_SETTINGS',
            settings: offscreenPartial,
          } satisfies RuntimeMessage)
          .catch(() => {});
      }

      if (session.tabId !== undefined && senderTabId !== session.tabId) {
        await sendToTabSafe(session.tabId, {
          type: 'SETTINGS_UPDATED',
          settings: updated,
        });
      }
    }

    return {ok: true};
  });
}

async function handleStatusUpdateFromOffscreen(
  message: Extract<RuntimeMessage, {type: 'STATUS_UPDATE'}>,
): Promise<void> {
  await enqueueStateTask(async () => {
    const prev = await loadSessionState();
    const targetTabId = message.tabId ?? prev.tabId;

    if (message.usage) {
      const delta = computeUsageDelta(prev.usage, message.usage);
      if (
        delta.requestCount > 0 ||
        delta.audioSecondsSent > 0 ||
        delta.estimatedCostUsd > 0
      ) {
        await addMonthlyUsageDelta(delta);
      }
    }

    if (message.state === 'idle') {
      await closeOffscreenDocument();
      const idle = createIdleSessionState();
      await saveSessionState(idle);
      await sendToTabSafe(targetTabId, {
        type: 'STATUS_UPDATE',
        state: 'idle',
        tabId: targetTabId,
        usage: idle.usage,
      });
      return;
    }

    if (message.state === 'error') {
      await closeOffscreenDocument();
      const errorSession: SessionState = {
        state: 'error',
        tabId: targetTabId,
        errorMessage:
          message.errorMessage ?? 'Capture stopped due to an error.',
        usage: message.usage ?? prev.usage,
      };
      await saveSessionState(errorSession);
      await sendToTabSafe(targetTabId, {
        type: 'STATUS_UPDATE',
        state: 'error',
        tabId: targetTabId,
        errorMessage: errorSession.errorMessage,
        usage: errorSession.usage,
      });
      return;
    }

    // state === 'capturing'
    const nextBadge =
      message.statusBadge === ''
        ? undefined
        : message.statusBadge !== undefined
          ? message.statusBadge
          : prev.statusBadge;

    const updatedSession: SessionState = {
      state: 'capturing',
      tabId: targetTabId,
      statusBadge: nextBadge,
      usage: message.usage ?? prev.usage,
    };
    await saveSessionState(updatedSession);

    if (message.statusBadge !== undefined) {
      await sendToTabSafe(targetTabId, {
        type: 'STATUS_UPDATE',
        state: 'capturing',
        tabId: targetTabId,
        statusBadge: nextBadge ?? '',
        usage: updatedSession.usage,
      });
    }
  });
}

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, sender, sendResponse) => {
    switch (message.type) {
      case 'START_CAPTURE':
        void handleStartCapture(message.tabId, message.streamId).then(
          sendResponse,
        );
        return true;

      case 'STOP_CAPTURE':
        void handleStopCapture().then(sendResponse);
        return true;

      case 'GET_STATUS':
        void handleGetStatus().then(sendResponse);
        return true;

      case 'SETTINGS_UPDATED':
        void handleSettingsUpdated(message.settings, sender.tab?.id).then(
          sendResponse,
        );
        return true;

      case 'SUBTITLE_UPDATE':
        void sendToTabSafe(message.tabId, message);
        return false;

      case 'STATUS_UPDATE':
        // Only handle status reports sent from Offscreen Document (not self-broadcasts)
        if (!sender.tab) {
          void handleStatusUpdateFromOffscreen(message);
        }
        return false;

      case 'OPENAI_RESPONSE_FORMAT_UNSUPPORTED':
        if (!sender.tab) {
          void enqueueStateTask(() =>
            recordOpenAIUnsupportedResponseFormatModel(message.modelId),
          );
        }
        return false;

      default:
        return false;
    }
  },
);

// Clean up Offscreen Document and session state automatically when the captured tab is closed
chrome.tabs.onRemoved.addListener(removedTabId => {
  void enqueueStateTask(async () => {
    const session = await loadSessionState();
    if (session.state === 'capturing' && session.tabId === removedTabId) {
      await closeOffscreenDocument();
      await resetSessionState();
    }
  });
});
