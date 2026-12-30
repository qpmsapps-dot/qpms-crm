import express from 'express';
import {gateCombinedMutationRoutes} from '../services/combinedReleaseGate.js';
import * as defaultTrainingService from '../services/trainingService.js';
import * as defaultEvidenceService from '../services/trainingEvidenceService.js';
import { bindFieldTrainingProfile, fieldTrainingPath } from '../services/retailMisFieldTrainingScope.js';
import { safeTrainingError } from '../services/trainingAccessService.js';
import { isRetailHkTrainingReader } from '../services/retailTrainingReadScopeService.js';

function trainingLog(request, operation, result, sessionId = null) {
  console.info('[Training]', {
    route: request.originalUrl || request.url,
    operation,
    result,
    session_id: sessionId || request.params?.id || null,
    actor_profile_id: request.profile?.id || null,
  });
}
export function createTrainingRouter({
  requireAuth,
  getClient,
  service = defaultTrainingService,
  evidenceService = defaultEvidenceService,
  fieldOnly = false,
  bindFieldProfile = bindFieldTrainingProfile,
}) {
  if (typeof requireAuth !== 'function') throw new Error('createTrainingRouter requires requireAuth middleware.');
  if (typeof getClient !== 'function') throw new Error('createTrainingRouter requires getClient.');
  const router = express.Router();
gateCombinedMutationRoutes(router,{normalOperations:true,getClient});
  router.use(requireAuth);
  if (fieldOnly) router.use(async (request,response,next)=>{
    response.set('Cache-Control','private, no-store');
    if (!fieldTrainingPath('/api/mobile-access/training'+request.path)) {
      return response.status(403).json({ok:false,code:'training_field_path_forbidden',message:'This action is not available in field Training.'});
    }
    try { request.profile = await bindFieldProfile(getClient(),request.authUser,request.profile); }
    catch(error) { return safeTrainingError(response,error); }
    return next();
  });
  router.use((request, response, next) => {
    if (!fieldOnly && isRetailHkTrainingReader(request.profile) && (!['GET', 'HEAD'].includes(request.method)
        || !/^\/sessions(?:\/[^/]+(?:\/evidence\/(?:[^/]+\/view-url|batch-view))?)?\/?$/.test(request.path))) {
      return response.status(403).json({ ok: false, code: 'training_read_only', message: 'HK MIS Training access is read-only.' });
    }
    return next();
  });

  const route = (operation, handler, { status = 200 } = {}) => async (request, response) => {
    try {
      const result = await handler(request, getClient());
      if(fieldOnly && result?.upload?.signed_upload_url?.startsWith('/api/training/sessions/')){
        result.upload={...result.upload,signed_upload_url:result.upload.signed_upload_url.replace('/api/training/','/api/mobile-access/training/')};
      }
      trainingLog(request, operation, 'success', result?.session?.id || result?.id);
      response.status(status).json({ ok: true, ...result });
    } catch (error) {
      trainingLog(request, operation, 'failed');
      safeTrainingError(response, error);
    }
  };

  router.get('/categories', route('list_categories', async (request, client) => ({
    categories: await service.listTrainingCategories(client, request.profile),
  })));

  router.get('/types', route('list_types', async (request, client) => ({
    training_types: await service.listTrainingTypes(client, request.profile),
  })));

  router.get('/topics', route('list_topics', async (request, client) => ({
    topics: await service.listTrainingTopics(client, request.profile, request.query || {}),
  })));

  router.get('/zones', route('list_zones', async (request, client) => ({ zones: await service.listTrainingZones(client, request.profile) })));
  router.get('/stores', route('search_stores', async (request, client) => service.searchTrainingRetailStores(client, request.profile, request.query || {})));
  router.put('/sessions/:id/evidence/:evidenceId/content', express.raw({ type: ['image/jpeg', 'image/png', 'application/pdf'], limit: '5mb' }), route('evidence_content', async (request, client) => ({
    evidence: await evidenceService.uploadTrainingEvidenceContent(client, request.profile, request.params.id, request.params.evidenceId, request.body, request.get('content-type')),
  })));

  router.get('/site-staff', route('site_staff', async (request, client) => ({
    staff: await service.searchTrainingSiteStaff(client, request.profile, request.query || {}),
  })));

  router.post('/sessions', route('create_session', async (request, client) => ({
    ...(await service.createTrainingSession(client, request.profile, request.body || {})),
  }), { status: 201 }));

  router.get('/sessions', route('list_sessions', async (request, client) => ({
    sessions: await service.listTrainingSessions(client, request.profile, request.query || {}),
  })));

  router.get('/sessions/batch', route('get_sessions_batch', async (request, client) => ({
    sessions: await service.getTrainingSessionsForExport(client, request.profile, typeof request.query.ids === 'string' ? request.query.ids.split(',') : []),
  })));

  router.get('/sessions/:id', route('get_session', async (request, client) => ({
    ...(await service.getTrainingSession(client, request.profile, request.params.id)),
  })));

  router.patch('/sessions/:id', route('update_session', async (request, client) => ({
    ...(await service.updateTrainingSession(client, request.profile, request.params.id, request.body || {})),
  })));

  router.post('/sessions/:id/attendees', route('add_attendee', async (request, client) => ({
    attendee: await service.addTrainingAttendee(client, request.profile, request.params.id, request.body || {}),
  }), { status: 201 }));

  router.delete('/sessions/:id/attendees/:attendeeId', route('remove_attendee', async (request, client) => ({
    attendee: await service.removeTrainingAttendee(client, request.profile, request.params.id, request.params.attendeeId),
  })));

  router.put('/sessions/:id/topics', route('set_topics', async (request, client) => ({
    topics: await service.setTrainingTopics(client, request.profile, request.params.id, request.body || {}),
  })));

  router.patch('/sessions/:id/topics/:sessionTopicId', route('update_topic', async (request, client) => ({
    topic: await service.updateTrainingTopic(client, request.profile, request.params.id, request.params.sessionTopicId, request.body || {}),
  })));

  router.post('/sessions/:id/evidence/upload-url', route('evidence_upload_url', async (request, client) => ({
    upload: await evidenceService.createTrainingEvidenceUploadUrl(client, request.profile, request.params.id, request.body || {}),
  })));

  router.post('/sessions/:id/evidence/complete', route('evidence_complete', async (request, client) => ({
    evidence: await evidenceService.completeTrainingEvidence(client, request.profile, request.params.id, request.body || {}),
  }), { status: 201 }));

  router.delete('/sessions/:id/evidence/:evidenceId', route('evidence_delete', async (request, client) => ({
    evidence: await evidenceService.deleteTrainingEvidence(client, request.profile, request.params.id, request.params.evidenceId),
  })));

  router.get('/sessions/:id/evidence/batch-view', route('evidence_batch_view_urls', async (request, client) => ({
    views: await evidenceService.createTrainingEvidenceViewUrls(client, request.profile, request.params.id, typeof request.query.ids === 'string' ? request.query.ids.split(',') : []),
  })));

  router.get('/sessions/:id/evidence/:evidenceId/view-url', route('evidence_view_url', async (request, client) => ({
    view: await evidenceService.createTrainingEvidenceViewUrl(client, request.profile, request.params.id, request.params.evidenceId),
  })));

  router.post('/sessions/:id/submit', route('submit_session', async (request, client) => ({
    ...(await service.submitTrainingSession(client, request.profile, request.params.id, {
      verifyEvidenceObjects: evidenceService.verifyTrainingEvidenceObjects,
    })),
  })));

  router.post('/sessions/:id/cancel', route('cancel_session', async (request, client) => ({
    ...(await service.cancelTrainingSession(client, request.profile, request.params.id)),
  })));

  return router;
}
