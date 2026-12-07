export interface ValidatedEndpointUrl {
  ok: true;
  normalizedUrl: string;
  originPattern: string;
  hostLabel: string;
  isLocalhost: boolean;
}

export interface InvalidEndpointUrl {
  ok: false;
  error: string;
}

export type EndpointUrlValidationResult =
  ValidatedEndpointUrl | InvalidEndpointUrl;

/**
 * Validates and normalizes an HTTP(S) base URL for a local or known-host model server.
 * Produces a port-free Chrome MV3 match pattern so permission matches any port on the host.
 */
export function validateEndpointBaseUrl(
  rawUrl: string,
): EndpointUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      ok: false,
      error:
        'Please enter an endpoint Base URL (e.g. http://localhost:8080/v1 or http://macmini.local:8080/v1).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error:
        'Invalid Base URL. Include http:// or https:// (e.g. http://macmini.local:8080/v1).',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Base URL must use http:// or https://.',
    };
  }

  if (!parsed.hostname) {
    return {
      ok: false,
      error: 'Base URL must include a valid hostname or IP address.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error:
        'Do not embed credentials in the Base URL. Use the API Key / Bearer Token field instead.',
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      error: 'Base URL must not include query parameters or fragments.',
    };
  }

  const normalizedPathname = parsed.pathname.replace(/\/+$/, '');
  const normalizedUrl = `${parsed.origin}${normalizedPathname}`;
  // Omit port numbers so the MV3 host permission pattern covers any port on this host cleanly.
  const originPattern = `${parsed.protocol}//${parsed.hostname}/*`;
  const hostLabel = parsed.host;
  const lowerHost = parsed.hostname.toLowerCase();
  const isLocalhost =
    lowerHost === 'localhost' ||
    lowerHost === '0.0.0.0' ||
    lowerHost === '[::1]' ||
    lowerHost === '::1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lowerHost);

  return {
    ok: true,
    normalizedUrl,
    originPattern,
    hostLabel,
    isLocalhost,
  };
}

/**
 * Checks whether Chrome has already granted optional host permission for the endpoint origin.
 */
export async function hasOriginPermission(rawUrl: string): Promise<boolean> {
  const validation = validateEndpointBaseUrl(rawUrl);
  if (!validation.ok) return false;
  if (!chrome.permissions?.contains) return true;
  return await chrome.permissions.contains({
    origins: [validation.originPattern],
  });
}

/**
 * Requests Chrome optional host permission for the single origin of the given endpoint URL.
 * Must be invoked from a user gesture (e.g. Popup button click).
 */
export async function requestOriginPermission(
  rawUrl: string,
): Promise<{ok: boolean; originPattern?: string; error?: string}> {
  const validation = validateEndpointBaseUrl(rawUrl);
  if (!validation.ok) {
    return {ok: false, error: validation.error};
  }
  if (!chrome.permissions?.request) {
    return {ok: true, originPattern: validation.originPattern};
  }

  try {
    const granted = await chrome.permissions.request({
      origins: [validation.originPattern],
    });
    if (!granted) {
      return {
        ok: false,
        originPattern: validation.originPattern,
        error: `Host permission denied for ${validation.originPattern}. Grant access to connect to this server.`,
      };
    }
    return {ok: true, originPattern: validation.originPattern};
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : `Failed to request host permission for ${validation.originPattern}.`;
    return {
      ok: false,
      originPattern: validation.originPattern,
      error: msg,
    };
  }
}

/**
 * Requests Chrome optional host permissions for one or more endpoint URLs in a
 * single `chrome.permissions.request()` call (deduplicating port-free origin patterns)
 * so the user gesture is preserved even when ASR and Translation run on different hosts.
 */
export async function requestOriginPermissions(
  rawUrls: string[],
): Promise<{ok: boolean; originPatterns?: string[]; error?: string}> {
  const uniquePatterns: string[] = [];
  const seen = new Set<string>();

  for (const rawUrl of rawUrls) {
    if (!rawUrl.trim()) continue;
    const validation = validateEndpointBaseUrl(rawUrl);
    if (!validation.ok) {
      return {ok: false, error: validation.error};
    }
    if (!seen.has(validation.originPattern)) {
      seen.add(validation.originPattern);
      uniquePatterns.push(validation.originPattern);
    }
  }

  if (uniquePatterns.length === 0) {
    return {ok: true, originPatterns: []};
  }
  if (!chrome.permissions?.request) {
    return {ok: true, originPatterns: uniquePatterns};
  }

  try {
    const granted = await chrome.permissions.request({
      origins: uniquePatterns,
    });
    if (!granted) {
      return {
        ok: false,
        originPatterns: uniquePatterns,
        error: `Host permission denied for ${uniquePatterns.join(', ')}. Grant access to connect to these servers.`,
      };
    }
    return {ok: true, originPatterns: uniquePatterns};
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : `Failed to request host permissions for ${uniquePatterns.join(', ')}.`;
    return {
      ok: false,
      originPatterns: uniquePatterns,
      error: msg,
    };
  }
}
