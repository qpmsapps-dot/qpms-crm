import { Router } from 'express';
import { validateKmAdjustmentRequest } from '../services/approvedKmAdjustmentService.js';
import { assertKmFinancialWritesAvailable } from '../services/kmFinancialWriteMaintenanceService.js';

export function canApproveManualKm(profile) {
  const role = String(profile?.role || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return profile?.is_active === true && profile?.web_access_enabled !== false &&
    !['inactive', 'disabled', 'deactivated'].includes(String(profile?.status || '').toLowerCase()) &&
    ['ADMIN', 'QPMSADMIN'].includes(role) && profile.id === 'd40c2b3f-87f1-4c34-8798-cf9b0d9ca784' &&
    profile.auth_user_id === '79cd196c-c6f3-404a-b22a-d4683afefa3f' && profile.employee_code === 'QPMSADMIN';
}
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

export function createApprovedKmAdjustmentRouter({ requireAuth, getClient, environment = process.env }) {
  if (typeof requireAuth !== 'function') throw new TypeError('Authentication middleware required');
  const router = Router();
  router.use(requireAuth, (req, res, next) => {
    if (!req.authUser?.id || !canApproveManualKm(req.profile) || req.profile.auth_user_id !== req.authUser.id) {
      return res.status(403).json({ ok: false, code: 'km_adjustment_forbidden' });
    }
    next();
  });
  const fail = (res, error) => {
    const code = String(error?.message || '');
    const status = error.statusCode || ({ '42501': 403, '23505': 409, '22023': 400, '55000': 409, 'P0002': 400 })[error.code] || 503;
    return res.status(status).json({ ok: false, code: /^km_[a-z_]+$/.test(code) ? code : 'km_adjustment_unavailable',
      message: /^km_[a-z_]+$/.test(code) ? code.replaceAll('_', ' ') : 'Manual KM adjustment service unavailable. Retry with the same approval reference.' });
  };
  router.get('/context', async (req, res) => {
    try {
      const employee = String(req.query.employeeCode || '').trim().toUpperCase();
      const claimMonth = String(req.query.claimMonth || '');
      const paymentMonth = String(req.query.paymentMonth || '');
      const month = /^\d{4}-(0[1-9]|1[0-2])-01$/;
      if (!employee || !month.test(claimMonth) || !month.test(paymentMonth)) {
        return res.status(400).json({ ok: false, code: 'km_adjustment_invalid' });
      }
      const client = getClient();
      const nextMonth = new Date(Date.UTC(Number(claimMonth.slice(0, 4)), Number(claimMonth.slice(5, 7)), 1)).toISOString().slice(0, 10);
      const [rates, profiles, totals] = await Promise.all([
        client.from('fo_attendance').select('id,attendance_date,travel_mode,rate_per_km')
          .eq('employee_code', employee).gte('attendance_date', claimMonth)
          .lt('attendance_date', nextMonth)
          .eq('payable_km_allowed', true).not('logout_time', 'is', null)
          .in('travel_mode', ['bike', 'own_vehicle', 'car']).gt('rate_per_km', 0)
          .order('attendance_date').limit(500),
        client.from('profiles').select('id,auth_user_id,employee_code,full_name,role,is_active,status,web_access_enabled')
          .eq('is_active', true).limit(1000),
        client.rpc('fo_manual_km_month', { p_employee: employee, p_month: paymentMonth }),
      ]);
      for (const result of [rates, profiles, totals]) if (result.error) throw result.error;
      res.json({ ok: true, rates: rates.data, totals: totals.data,
        enabled: environment.KM_MANUAL_ADJUSTMENTS_ENABLED === 'true' &&
          environment.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED === 'true' &&
          environment.KM_FINANCIAL_WRITES_EMERGENCY_PAUSE === 'false',
        authorities: profiles.data.filter(p => canApproveManualKm(p) && p.auth_user_id && p.employee_code !== employee)
          .map(p => ({ id: p.auth_user_id, name: p.full_name || p.employee_code })) });
    } catch (error) { fail(res, error); }
  });
  router.get('/audit', async (req, res) => {
    try {
      const employee = String(req.query.employeeCode || '').trim().toUpperCase();
      if (!employee) return res.status(400).json({ ok: false, code: 'km_employee_required' });
      // Bounded cursor pagination for the restricted internal audit view.
      let query = getClient().from('fo_approved_km_adjustments').select('*').eq('employee_code', employee).order('id').limit(100);
      if (req.query.after) {
        if (!uuid(req.query.after)) return res.status(400).json({ ok: false, code: 'km_cursor_invalid' });
        query = query.gt('id', req.query.after);
      }
      const { data, error } = await query;
      if (error) throw error;
      res.json({ ok: true, rows: data, nextCursor: data?.length === 100 ? data.at(-1).id : null });
    } catch (error) { fail(res, error); }
  });
  router.post('/submit', async (req, res) => {
    try {
      try {
        validateKmAdjustmentRequest(req.body);
        if (!uuid(req.body.approvalAuthority) || !uuid(req.body.rateAttendanceId) ||
            (req.body.reversalOf != null && !uuid(req.body.reversalOf))) throw new TypeError();
      } catch { return res.status(400).json({ ok: false, code: 'km_adjustment_invalid' }); }
      if (environment.KM_MANUAL_ADJUSTMENTS_ENABLED !== 'true' || environment.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED !== 'true') {
        return res.status(503).json({ ok: false, code: 'km_adjustment_not_enabled', message: 'Manual KM posting awaits release approval.' });
      }
      assertKmFinancialWritesAvailable({ environment, scopedAdminAction: true });
      if (req.body.approvalAuthority !== req.authUser.id) return res.status(403).json({ ok: false, code: 'km_final_approver_mismatch' });
      const row = validateKmAdjustmentRequest(req.body);
      const { data, error } = await getClient().rpc('rpc_submit_approved_km_adjustment', {
        p_actor: req.authUser.id, p_employee: row.employee_code, p_claim_month: row.claim_month,
        p_payment_month: row.payment_month, p_km: row.adjustment_km, p_reason: row.reason,
        p_reference: row.approval_reference, p_authority: req.authUser.id,
        p_rate_attendance: req.body.rateAttendanceId, p_reversal_of: req.body.reversalOf || null,
      });
      if (error) throw error;
      if (data?.ok !== true) throw new Error('Invalid adjustment receipt');
      return res.json(data);
    } catch (error) { return fail(res, error); }
  });
  return router;
}
