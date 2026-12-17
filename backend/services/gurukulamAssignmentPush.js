import { sendFirebaseMessage } from './firebaseAdminService.js';

export async function deliverGurukulamAssignment(serviceClient, sender = sendFirebaseMessage, pilotSchool = null) {
  const claim = await serviceClient.rpc('gurukulam_assignment_alert', { action: 'claim', pilot_school: pilotSchool });
  if (claim.error) throw claim.error;
  if (!claim.data) return false;
  const { ticket_id: id, auth_user_id: recipient, token } = claim.data;
  const result = await sender({
    token,
    notification: {
      title: 'New task · Gurukulam',
      body: 'Tap to review your assigned ticket.',
    },
    data: { type: 'gurukulam_assignment', ticket_id: id, recipient },
    android: {
      priority: 'high',
      notification: {
        channelId: 'gurukulam_assignments',
        defaultSound: true,
        visibility: 'private',
        tag: id,
      },
    },
    apns: { payload: { aps: { sound: 'default', threadId: id } } },
  });
  if (result.ok) {
    const completed = await serviceClient.rpc('gurukulam_assignment_alert', {
      action: 'complete', target: id,
    });
    if (completed.error) throw completed.error;
  }
  return true;
}

export function startGurukulamAssignmentPush(serviceClient, pilotSchool) {
  if (!serviceClient || !pilotSchool) return;
  let delivering = false;
  const timer = setInterval(async () => {
    if (delivering) return;
    delivering = true;
    try {
      for (let batch = 0; batch < 20; batch += 1) {
        if (!await deliverGurukulamAssignment(serviceClient, sendFirebaseMessage, pilotSchool)) break;
      }
    } catch (error) {
      console.error('Gurukulam assignment delivery failed', { code: error.code });
    } finally {
      delivering = false;
    }
  }, 10000);
  timer.unref();
}
