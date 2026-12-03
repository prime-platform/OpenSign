// Event rules and payload builders for outbound document-event webhooks.
// Pure functions only: callers pass in document JSON and any lookups.

// Download links in webhook payloads stay valid for this long.
export const LINK_TTL_SECONDS = 600;

// `toIso` turns a Date, ISO string, or Parse date JSON into an ISO string (or null).
function toIso(value) {
  if (!value) return null;
  const raw = value?.iso ?? value;
  const date = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// `isFirstView` is true when nobody has viewed or signed the document yet.
// Pass the audit trail as it was BEFORE recording the current view.
export function isFirstView(auditTrailBefore) {
  const trail = Array.isArray(auditTrailBefore) ? auditTrailBefore : [];
  return !trail.some(
    entry => entry?.ViewedOn || entry?.Activity === 'Viewed' || entry?.Activity === 'Signed'
  );
}

// `buildViewedData` builds `data` for document.viewed.
export function buildViewedData({ viewedAt, contactId, contact }) {
  return {
    viewedAt: toIso(viewedAt),
    viewer: {
      contactId: contactId || null,
      name: contact?.Name || null,
      email: contact?.Email || null,
    },
  };
}

// `buildSigners` lists everyone with a Signed audit-trail entry, in trail order.
function buildSigners(doc) {
  const trail = Array.isArray(doc?.AuditTrail) ? doc.AuditTrail : [];
  const contacts = Array.isArray(doc?.Signers) ? doc.Signers : [];
  return trail
    .filter(entry => entry?.Activity === 'Signed')
    .map(entry => {
      const ptr = entry?.UserPtr || {};
      const signedAt = toIso(entry?.SignedOn);
      if (ptr.className === 'contracts_Contactbook') {
        const contact = contacts.find(c => c?.objectId === ptr.objectId);
        return {
          type: 'contact',
          id: ptr.objectId || null,
          name: contact?.Name || null,
          email: contact?.Email || null,
          signedAt,
        };
      }
      const owner = doc?.ExtUserPtr || {};
      return {
        type: 'owner',
        id: owner.objectId || ptr.objectId || null,
        name: owner.Name || null,
        email: owner.Email || null,
        signedAt,
      };
    });
}

// `buildCompletedData` builds `data` for document.completed.
// `getLink(url, ttlSeconds)` returns a fresh download link; it is called on every attempt.
export async function buildCompletedData({
  doc,
  certificateUrl,
  certificateError,
  getLink,
  now = new Date(),
}) {
  const signers = buildSigners(doc);
  const signedTimes = signers.map(s => s.signedAt).filter(Boolean).sort();
  const completedAt = signedTimes.length ? signedTimes[signedTimes.length - 1] : now.toISOString();

  const signedPdfUrl = doc?.SignedUrl ? await getLink(doc.SignedUrl, LINK_TTL_SECONDS) : null;
  const certificateLink = certificateUrl ? await getLink(certificateUrl, LINK_TTL_SECONDS) : null;

  return {
    completedAt,
    documentHash: doc?.DocumentHash || null,
    files: {
      signedPdfUrl,
      certificateUrl: certificateLink,
      certificateError: certificateError || null,
      linksExpireInSeconds: LINK_TTL_SECONDS,
    },
    signers,
  };
}

// `buildDeclinedData` builds `data` for document.declined (signer decline or owner revoke).
export function buildDeclinedData({ doc, userId, isCreator, reason, declinedAt }) {
  const placeholders = Array.isArray(doc?.Placeholders) ? doc.Placeholders : [];
  const match = placeholders.find(
    p => p?.Role !== 'prefill' && p?.signerPtr?.UserId?.objectId === userId
  );
  const signer = match?.signerPtr;
  return {
    declinedAt: toIso(declinedAt),
    reason: reason || null,
    declinedBy: {
      role: isCreator ? 'owner' : 'signer',
      userId: userId || null,
      contactId: signer?.objectId || null,
      name: signer?.Name || null,
      email: signer?.Email || match?.email || null,
    },
  };
}

// `buildExpiredData` builds `data` for document.expired.
export function buildExpiredData(doc) {
  return { expiredAt: toIso(doc?.ExpiryDate) };
}
