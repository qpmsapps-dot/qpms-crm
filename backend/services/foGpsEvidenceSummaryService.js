import {runOwnedBackgroundJob} from './backgroundJobOwnership.js';
export function startFoGpsEvidenceSummaryWorker(client, environment = process.env, {
  schedule = setInterval, logger = console,
} = {}) {
  if (String(environment.FO_GPS_EVIDENCE_REFRESH_ENABLED || '').toLowerCase() !== 'true') return null;
  if (!client?.rpc) {
    logger.warn('[GPS evidence summaries] service-role client unavailable; worker disabled');
    return null;
  }
  let running = false;
  let skippedSince = null;
  let lastSkipWarning = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const owned = await runOwnedBackgroundJob(client,'gps_summary',async()=>{
      const { error, data } = await client.rpc('rpc_refresh_fo_gps_evidence_summaries_v1', { p_limit: 5 });
      if (error || data?.failed) logger.warn('[GPS evidence summaries] refresh incomplete', {
        code: error?.code || 'GPS_EVIDENCE_RETRY_QUEUED',
      });
      });
      if (!owned.ran) {
        const now=Date.now();
        skippedSince ??= now;
        if (now-skippedSince>=15*60_000 && now-lastSkipWarning>=15*60_000) {
          logger.warn('[GPS evidence summaries] ownership unavailable for 15 minutes; inspect durable queue', {reason:owned.reason});
          lastSkipWarning=now;
        }
      } else { skippedSince=null;lastSkipWarning=0; }
    } catch {
      logger.warn('[GPS evidence summaries] unavailable; durable queue retained');
    } finally { running = false; }
  };
  const timer = schedule(tick, 60_000);
  timer.unref?.();
  return timer;
}
