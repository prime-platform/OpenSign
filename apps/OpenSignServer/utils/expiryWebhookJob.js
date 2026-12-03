// Periodic check that reports newly expired documents through the webhook sender.
//
// OpenSign has no code that marks a document as expired; expiry is only a date
// comparison. This job finds open documents whose ExpiryDate has passed, marks each
// with `ExpiredWebhookAt` (so it is reported once), and emits `document.expired`.
// Uses the global `Parse` that Parse Server installs, so start it after the server.

import { emitWebhook, isWebhookEnabled, warnWebhookConfigOnce } from './webhooks.js';
import { buildExpiredData } from './webhookEvents.js';

const DEFAULT_SCAN_MINUTES = 24 * 60; // once a day
const FIRST_RUN_DELAY_MS = 60 * 1000;
// setInterval holds a 32-bit signed delay; above this Node silently falls back to 1 ms
const MAX_TIMER_MS = 2147483647;

// `scanIntervalMinutes` reads WEBHOOK_EXPIRY_SCAN_MINUTES, falling back to the daily
// default when it is missing, not a positive number, or too large for a timer.
function scanIntervalMinutes() {
  const raw = process.env.WEBHOOK_EXPIRY_SCAN_MINUTES;
  if (raw === undefined || raw === '') return DEFAULT_SCAN_MINUTES;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes * 60 * 1000 > MAX_TIMER_MS) {
    console.warn(
      `[webhook] WEBHOOK_EXPIRY_SCAN_MINUTES="${raw}" is invalid; using ${DEFAULT_SCAN_MINUTES}.`
    );
    return DEFAULT_SCAN_MINUTES;
  }
  return minutes;
}

let started = false;
let scanning = false;

// `runExpiryScan` reports up to `limit` expired documents not yet reported; returns how many.
// `ExpiredWebhookAt` alone prevents repeats. There is no lookback window: this assumes a
// fresh deployment with no older expired documents (otherwise the first runs report them all).
export async function runExpiryScan({ now = new Date(), limit = 100 } = {}) {
  const query = new Parse.Query('contracts_Document');
  query.exists('SignedUrl');
  query.lessThan('ExpiryDate', now);
  query.notEqualTo('IsCompleted', true);
  query.notEqualTo('IsDeclined', true);
  query.notEqualTo('IsArchive', true);
  query.notEqualTo('Type', 'Folder');
  query.doesNotExist('ExpiredWebhookAt');
  query.select(['Name', 'ExpiryDate']);
  query.limit(limit);
  const docs = await query.find({ useMasterKey: true });

  let emitted = 0;
  for (const doc of docs) {
    try {
      // mark first so the next scan skips it, even if delivery later fails
      doc.set('ExpiredWebhookAt', now);
      await doc.save(null, { useMasterKey: true });

      const json = doc.toJSON();
      const data = buildExpiredData(json);
      emitWebhook({
        event: 'document.expired',
        eventId: `${doc.id}:expired`,
        occurredAt: data.expiredAt || now.toISOString(),
        document: { id: doc.id, name: json.Name },
        buildData: () => data,
      });
      emitted++;
    } catch (err) {
      console.log(`[webhook] expiry check skipped ${doc.id}: ${err?.message}`);
    }
  }
  return emitted;
}

// `tick` runs one scan unless the previous one is still running.
async function tick() {
  if (scanning) return;
  scanning = true;
  try {
    const count = await runExpiryScan();
    if (count > 0) console.log(`[webhook] expiry check reported ${count} document(s).`);
  } catch (err) {
    console.log('[webhook] expiry check failed: ', err?.message);
  } finally {
    scanning = false;
  }
}

// `startExpiryWebhookJob` starts the periodic check when WEBHOOK_URL is set.
export function startExpiryWebhookJob() {
  if (started || !isWebhookEnabled()) return;
  started = true;
  warnWebhookConfigOnce();
  const minutes = scanIntervalMinutes();
  setTimeout(tick, FIRST_RUN_DELAY_MS);
  setInterval(tick, minutes * 60 * 1000);
  console.log(`[webhook] expiry check every ${minutes} minute(s).`);
}
