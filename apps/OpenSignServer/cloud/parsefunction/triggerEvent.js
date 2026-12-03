import axios from 'axios';
import { cloudServerUrl, serverAppId } from '../../Utils.js';
import { emitWebhook, isWebhookEnabled } from '../../utils/webhooks.js';
import { buildViewedData, isFirstView } from '../../utils/webhookEvents.js';

// `loadContact` returns the viewer's name and email for the webhook payload.
async function loadContact(contactId) {
  try {
    const query = new Parse.Query('contracts_Contactbook');
    query.select(['Name', 'Email']);
    const contact = await query.get(contactId, { useMasterKey: true });
    return contact?.toJSON() || null;
  } catch (err) {
    console.log('triggerEvent webhook contact lookup failed: ', err?.message);
    return null;
  }
}

export default async function triggerEvent(request) {
  const event = request.params.event;
  const body = request.params.body;
  const docId = body.objectId;
  const contactId = request.params.contactId;
  const serverUrl = cloudServerUrl; //process.env.SERVER_URL;
  const appId = serverAppId;
  const sessiontoken = request.headers?.sessiontoken;

  try {
    const docQuery = new Parse.Query('contracts_Document');
    docQuery.select(['Name', 'IsEnableOTP', 'SignedUrl', 'AuditTrail']);
    const docRes = await docQuery.get(docId, { useMasterKey: true });
    const _docRes = docRes && docRes?.toJSON();
    const isEnableOTP = docRes?.get('IsEnableOTP') || false;
    const ipAddress = request.headers['x-real-ip'] || '';

    if (isEnableOTP) {
      let userId;
      if (sessiontoken) {
        const userRes = await axios.get(serverUrl + '/users/me', {
          headers: {
            'X-Parse-Application-Id': appId,
            'X-Parse-Session-Token': sessiontoken,
          },
        });
        userId = userRes.data && userRes.data.objectId;
      }
      if (!userId) {
        return { message: 'User not found!' };
      }
    }

    if (event === 'viewed' && contactId) {
      const auditTrail = Array.isArray(_docRes.AuditTrail) ? _docRes.AuditTrail : [];
      // first view by anyone, judged before this view is recorded
      const firstView = isFirstView(auditTrail);
      const contactPtr = {
        __type: 'Pointer',
        className: 'contracts_Contactbook',
        objectId: contactId,
      };
      const date = new Date().toISOString();
      const newEntry = {
        UserPtr: contactPtr,
        SignedUrl: _docRes?.SignedUrl || '',
        Activity: 'Viewed',
        ipAddress,
        ViewedOn: date,
      };

      const existingIndex = auditTrail.findIndex(x => x?.UserPtr?.objectId === contactId);

      let updatedAuditTrail;

      if (existingIndex !== -1) {
        // update existing entry
        updatedAuditTrail = [...auditTrail];
        updatedAuditTrail[existingIndex] = {
          ...updatedAuditTrail[existingIndex],
          SignedUrl: _docRes?.SignedUrl || updatedAuditTrail[existingIndex]?.SignedUrl || '',
          Activity: 'Viewed',
          ipAddress,
          ViewedOn: date,
        };
      } else {
        // add new entry
        updatedAuditTrail = [...auditTrail, newEntry];
      }

      // save only once
      const updateDoc = new Parse.Object('contracts_Document');
      updateDoc.id = docRes.id;
      updateDoc.set('AuditTrail', updatedAuditTrail);
      await updateDoc.save(null, { useMasterKey: true });

      // notify the webhook receiver once per document (not awaited)
      if (firstView && isWebhookEnabled()) {
        // look the contact up once and reuse it across delivery retries
        let contactPromise;
        emitWebhook({
          event: 'document.viewed',
          eventId: `${docRes.id}:viewed`,
          occurredAt: date,
          document: { id: docRes.id, name: docRes.get('Name') },
          buildData: async () =>
            buildViewedData({
              viewedAt: date,
              contactId,
              contact: await (contactPromise ||= loadContact(contactId)),
            }),
        });
      }
    }

    return { message: 'event called!' };
  } catch (err) {
    console.log(
      `triggerEvent error: `,
      err?.response?.data?.error || err?.message || 'Something went wrong!'
    );
    return { message: 'Something went wrong!' };
  }
}
