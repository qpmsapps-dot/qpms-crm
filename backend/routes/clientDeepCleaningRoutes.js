import express from 'express';
import {gateCombinedMutationRoutes} from '../services/combinedReleaseGate.js';
import { listDeliveredCleaningSchedules } from '../services/retailCleaningDeliveryService.js';
import { bindFieldCleaningProfile, fieldCleaningPath } from '../services/retailMisFieldCleaningScope.js';
import { retailFoStateKey } from '../services/retailFoStoreScope.js';
import {
  completeClientDeepCleaningUpload,
  createClientDeepCleaningSubmission,
  createClientDeepCleaningUploadUrl,
  createClientDeepCleaningUploadViewUrl,
  deleteClientDeepCleaningUpload,
  listClientDeepCleaningSubmissions,
  loadOwnedSubmission,
  safeClientDeepCleaningError,
  searchRelianceRetailStores,
  submitClientDeepCleaningSubmission,
  updateClientDeepCleaningDraft,
} from '../services/clientDeepCleaningService.js';

export function createClientDeepCleaningRouter({ requireAuth, getClient, fieldOnly=false, bindFieldProfile=bindFieldCleaningProfile }) {
  if (typeof requireAuth !== 'function') {
    throw new Error('createClientDeepCleaningRouter requires requireAuth middleware.');
  }
  if (typeof getClient !== 'function') {
    throw new Error('createClientDeepCleaningRouter requires getClient.');
  }

  const router = express.Router();
gateCombinedMutationRoutes(router,{normalOperations:true,getClient});
  router.use(requireAuth);
  if(fieldOnly)router.use(async(request,response,next)=>{
    response.set('Cache-Control','private, no-store');
    if(!fieldCleaningPath('/api/mobile-access/deep-cleaning'+request.path))
      return response.status(403).json({ok:false,code:'cleaning_field_path_forbidden',message:'This action is not available for field MIS Deep Cleaning.'});
    try {request.profile=await bindFieldProfile(getClient(),request.authUser,request.profile);}
    catch(error){return safeClientDeepCleaningError(response,error);}
    return next();
  });

  // FO execution and explicitly granted IFMS viewing share one fail-closed contract.
  router.get('/schedules', async (request, response) => {
    try {
      response.json({ok:true,...await listDeliveredCleaningSchedules(getClient(),request.profile,request.query)});
    }catch(error){safeClientDeepCleaningError(response,error);}
  });

  router.get('/schedules/:id', async (request, response) => {
    try {
      response.json({ok:true,...await listDeliveredCleaningSchedules(getClient(),request.profile,request.query,{scheduleId:request.params.id})});
    } catch(error) { safeClientDeepCleaningError(response,error); }
  });

  router.get('/stores', async (request, response) => {
    try {
      const result = await searchRelianceRetailStores(
        getClient(),
        request.profile,
        request.query || {},
      );
      // Older TG pickers hide even eligible stores when the zone list is empty.
      // This response-only option is not a real zone and grants no access.
      const needsStateWideOption = !fieldOnly && retailFoStateKey(request.profile.state) === 'TG'
        && result.zone_required === false && result.zones.length === 0;
      const zones = needsStateWideOption
        ? [{ id: 'STATE_WIDE', zone_code: 'ALL_STORES', zone_name: 'All Telangana stores', state: 'TG' }]
        : result.zones;
      response.json({ ok: true, ...result, zones });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.post('/submissions', async (request, response) => {
    try {
      const row = await createClientDeepCleaningSubmission(
        getClient(),
        request.profile,
        request.body || {},
      );
      response.status(201).json({ ok: true, submission: row });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.get('/submissions', async (request, response) => {
    try {
      const result = await listClientDeepCleaningSubmissions(
        getClient(),
        request.profile,
        request.query || {},
      );
      response.json({ ok: true, ...result });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.get('/submissions/:id', async (request, response) => {
    try {
      const submission = await loadOwnedSubmission(
        getClient(),
        request.profile,
        request.params.id,
        { includeUploads: true },
      );
      response.json({ ok: true, submission });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.patch('/submissions/:id', async (request, response) => {
    try {
      const submission = await updateClientDeepCleaningDraft(
        getClient(),
        request.profile,
        request.params.id,
        request.body || {},
      );
      response.json({ ok: true, submission });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.post('/submissions/:id/upload-url', async (request, response) => {
    try {
      const upload = await createClientDeepCleaningUploadUrl(
        getClient(),
        request.profile,
        request.params.id,
        request.body || {},
      );
      response.json({ ok: true, upload });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.post('/submissions/:id/uploads/complete', async (request, response) => {
    try {
      const upload = await completeClientDeepCleaningUpload(
        getClient(),
        request.profile,
        request.params.id,
        request.body || {},
      );
      response.status(201).json({ ok: true, upload });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.delete('/submissions/:id/uploads/:uploadId', async (request, response) => {
    try {
      const upload = await deleteClientDeepCleaningUpload(
        getClient(),
        request.profile,
        request.params.id,
        request.params.uploadId,
      );
      response.json({ ok: true, upload });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.get('/submissions/:id/uploads/:uploadId/view-url', async (request, response) => {
    try {
      const view = await createClientDeepCleaningUploadViewUrl(
        getClient(),
        request.profile,
        request.params.id,
        request.params.uploadId,
      );
      response.json({ ok: true, view });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  router.post('/submissions/:id/submit', async (request, response) => {
    try {
      const submission = await submitClientDeepCleaningSubmission(
        getClient(),
        request.profile,
        request.params.id,
        request.body || {},
      );
      response.json({ ok: true, submission });
    } catch (error) {
      safeClientDeepCleaningError(response, error);
    }
  });

  return router;
}
