// Shared sender for outbound document-event webhooks.
//
// Every event source (view, completion, decline, expiry) calls `emitWebhook`
// without awaiting it. This module owns the transport: URL and API key from
// the environment, headers, timeout, and in-memory retries. It never throws,
// so a failing receiver can never break signing or completion.
//
// Only Node built-ins are used (global fetch, AbortSignal.timeout).

const DEFAULT_DELAYS_MS = [0, 5000, 20000, 60000];
const DEFAULT_TIMEOUT_MS = 10000;

let configWarned = false;

const sleep = ms => (ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve());

// `isWebhookEnabled` is true when a receiver URL is configured.
export function isWebhookEnabled() {
  return Boolean(process.env.WEBHOOK_URL && process.env.WEBHOOK_URL.trim());
}

// `warnWebhookConfigOnce` logs configuration problems once per process.
export function warnWebhookConfigOnce(logger = console) {
  if (configWarned || !isWebhookEnabled()) return;
  configWarned = true;
  try {
    const url = new URL(process.env.WEBHOOK_URL.trim());
    if (url.protocol !== 'https:') {
      logger.warn('[webhook] WEBHOOK_URL is not HTTPS; the API key is sent with every request.');
    }
  } catch {
    logger.warn('[webhook] WEBHOOK_URL is not a valid URL; webhooks will fail.');
  }
  if (!process.env.WEBHOOK_API_KEY) {
    logger.warn('[webhook] WEBHOOK_API_KEY is not set; requests are sent without X-API-Key.');
  }
}

// `shouldRetry` decides whether a failed attempt is worth repeating.
// `null` means no HTTP status: network error, timeout, or payload build failure.
export function shouldRetry(status) {
  if (status === null || status === undefined) return true;
  if (status === 429) return true;
  return status >= 500;
}

// `describeTarget` returns the URL without query string, for logs.
function describeTarget(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'invalid-url';
  }
}

/**
 * Send one webhook event, retrying in memory.
 *
 * @param {object} event
 * @param {string} event.event       e.g. 'document.completed'
 * @param {string} event.eventId     stable id the receiver dedupes on, e.g. '<docId>:completed'
 * @param {string} event.occurredAt  ISO time the event happened
 * @param {{id: string, name: string}} event.document
 * @param {() => (object|Promise<object>)} event.buildData  called on every attempt
 * @param {object} [options]  overrides: url, apiKey, delaysMs, timeoutMs, fetchImpl, logger
 * @returns {Promise<{delivered: boolean, attempts: number, status: number|null}>}
 */
export async function emitWebhook(
  { event, eventId, occurredAt, document, buildData },
  options = {}
) {
  const logger = options.logger || console;
  let attempts = 0;
  let status = null;
  try {
    const url = (options.url ?? process.env.WEBHOOK_URL ?? '').trim();
    if (!url) return { delivered: false, attempts: 0, status: null };

    const apiKey = options.apiKey ?? process.env.WEBHOOK_API_KEY ?? '';
    const delaysMs = options.delaysMs || DEFAULT_DELAYS_MS;
    const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const target = describeTarget(url);

    for (let i = 0; i < delaysMs.length; i++) {
      await sleep(delaysMs[i]);
      attempts = i + 1;
      status = null;
      let failure = '';
      try {
        const data = (await buildData?.()) ?? {};
        const body = JSON.stringify({
          eventId,
          event,
          occurredAt,
          document: { id: document?.id ?? null, name: document?.name ?? null },
          data,
        });
        const headers = {
          'Content-Type': 'application/json',
          'X-OpenSign-Event': event,
          'X-OpenSign-Event-Id': eventId,
        };
        if (apiKey) headers['X-API-Key'] = apiKey;

        const res = await fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = res.status;
        if (status >= 200 && status < 300) {
          return { delivered: true, attempts, status };
        }
        failure = `HTTP ${status}`;
      } catch (err) {
        failure = err?.name === 'TimeoutError' ? `timeout after ${timeoutMs}ms` : err?.message;
      }

      const last = i === delaysMs.length - 1;
      if (!shouldRetry(status)) {
        logger.error(`[webhook] ${eventId} rejected by ${target}: ${failure}; not retrying.`);
        return { delivered: false, attempts, status };
      }
      if (last) {
        logger.error(`[webhook] ${eventId} failed after ${attempts} attempts to ${target}: ${failure}`);
      } else {
        logger.warn(`[webhook] ${eventId} attempt ${attempts} to ${target} failed: ${failure}`);
      }
    }
    return { delivered: false, attempts, status };
  } catch (err) {
    logger.error(`[webhook] ${eventId} unexpected error: ${err?.message}`);
    return { delivered: false, attempts, status };
  }
}
