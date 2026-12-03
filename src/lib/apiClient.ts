import { getAuthHeaders } from './firebase';

export class ApiRequestError extends Error {
  status: number;
  isHtmlResponse: boolean;

  constructor(message: string, status = 500, isHtmlResponse = false) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.isHtmlResponse = isHtmlResponse;
  }
}

function looksLikeHtml(body: string, contentType: string | null): boolean {
  if (contentType && contentType.toLowerCase().includes('text/html')) {
    return true;
  }
  const trimmed = body.trimStart().toLowerCase();
  return trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<');
}

export async function postApiJson<T>(
  url: string,
  payload: unknown,
  options?: { retries?: number },
): Promise<T> {
  const maxAttempts = (options?.retries ?? 1) + 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      const contentType = res.headers.get('content-type');
      const rawText = await res.text();

      if (looksLikeHtml(rawText, contentType)) {
        const err = new ApiRequestError(
          'API server returned an HTML page instead of JSON. The server may be restarting.',
          res.status || 503,
          true,
        );
        if (attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 750));
          lastError = err;
          continue;
        }
        throw err;
      }

      let parsed: Record<string, unknown> = {};
      if (rawText.trim()) {
        try {
          parsed = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          throw new ApiRequestError(
            'Received an invalid response from the server. Please try again.',
            res.status || 500,
            false,
          );
        }
      }

      if (!res.ok) {
        const serverErrMsg =
          typeof parsed.error === 'string' && parsed.error.trim()
            ? parsed.error
            : `Request failed (HTTP ${res.status})`;
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 750));
          lastError = new ApiRequestError(serverErrMsg, res.status, false);
          continue;
        }
        throw new ApiRequestError(serverErrMsg, res.status, false);
      }

      return parsed as T;
    } catch (err) {
      lastError = err;
      if (err instanceof ApiRequestError && !err.isHtmlResponse && err.status < 500) {
        throw err;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 750));
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Request failed.');
}

export async function getApiJson<T>(url: string): Promise<T> {
  const headers = await getAuthHeaders();
  const res = await fetch(url, { method: 'GET', headers });
  const contentType = res.headers.get('content-type');
  const rawText = await res.text();
  if (looksLikeHtml(rawText, contentType)) {
    throw new ApiRequestError(
      'API server returned an HTML page instead of JSON. The server may be restarting.',
      res.status || 503,
      true,
    );
  }
  const parsed = rawText.trim() ? (JSON.parse(rawText) as Record<string, unknown>) : {};
  if (!res.ok) {
    const serverErrMsg =
      typeof parsed.error === 'string' && parsed.error.trim()
        ? parsed.error
        : `Request failed (HTTP ${res.status})`;
    throw new ApiRequestError(serverErrMsg, res.status, false);
  }
  return parsed as T;
}

