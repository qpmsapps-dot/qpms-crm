import { Router } from 'express';
import { validateKmAdjustmentRequest } from '../services/approvedKmAdjustmentService.js';

function allowed(profile) {
  const role = String(profile?.role || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return profile?.is_active === true && profile?.web_access_enabled !== false &&
    (role === 'ADMIN' || role === 'QPMSADMIN');
}

/**
 * Authenticated, fail-closed entry point for approved KM adjustments.
 * Submission is intentionally disabled until trusted rate/baseline resolution,
 * atomic approval audit, and financial reporting are implemented and verified.
 */
export function createApprovedKmAdjustmentRouter({ requireAuth }) {
  if (typeof requireAuth !== 'function') throw new TypeError('Authentication middleware required');
  const router = Router();
  router.post('/submit', requireAuth, (req, res) => {
    if (!req.authUser?.id && !req.user?.id) {
      return res.status(403).json({ ok: false, code: 'km_actor_missing' });
    }
    if (!allowed(req.profile)) {
      return res.status(403).json({ ok: false, code: 'km_adjustment_forbidden' });
    }
    try {
      validateKmAdjustmentRequest(req.body);
    } catch {
      return res.status(400).json({ ok: false, code: 'km_adjustment_invalid' });
    }
    return res.status(503).json({
      ok: false,
      code: 'km_adjustment_not_enabled',
      message: 'KM adjustment posting is disabled pending financial and audit validation.',
    });
  });
  return router;
}
