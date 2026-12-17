import { Router } from 'express';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const schoolCode = (value) => String(value ?? '').trim().toUpperCase();
const validSchoolCode = (value) => /^[A-Z0-9][A-Z0-9._-]{0,79}$/.test(value);
const invalid = (message) => Object.assign(new Error(message), { status: 400 });

export function parseGurukulamAdminDraft(action, body = {}) {
  if (action === 'schools') return {};
  if (action === 'principal') {
    const school_code = schoolCode(body.school_code);
    const full_name = String(body.full_name ?? '').trim();
    const mobile = String(body.mobile ?? '').trim().replace(/[\s()-]/g, '');
    if (!validSchoolCode(school_code) || !full_name || full_name.length > 160 || !/^(?:\+91)?[6-9]\d{9}$/.test(mobile)) {
      throw invalid('Enter one Gurukulam school, the Principal’s name and one valid mobile number.');
    }
    return { school_code, full_name, mobile: mobile.startsWith('+91') ? mobile : '+91' + mobile };
  }
  const role = body.role;
  if (!['fo', 'help_desk'].includes(role) || !Array.isArray(body.school_codes) || body.school_codes.length > 250) {
    throw invalid('Choose a valid Gurukulam role and school scope.');
  }
  const school_codes = [...new Set(body.school_codes.map(schoolCode))];
  if (school_codes.some(code => !validSchoolCode(code)) || (role === 'fo' ? school_codes.length === 0 : school_codes.length > 0)) {
    throw invalid('Field Officers need assigned schools; Help Desk is Gurukulam-wide and read-only.');
  }
  if (action === 'validate_employee') return { role, school_codes };
  if (action !== 'save_employee' || !UUID.test(body.profile_id ?? '')) {
    throw invalid('Select one existing QPMS employee.');
  }
  return { role, school_codes, profile_id: body.profile_id };
}

export function parseGurukulamBulkCandidates(body = {}) {
  if (!Array.isArray(body.candidates) || body.candidates.length < 1 || body.candidates.length > 250) {
    throw invalid('Provide between 1 and 250 principal candidates.');
  }
  const str = (value, max) => typeof value === 'string' && value.length <= max ? value.trim() : null;
  return body.candidates.map(row => {
    const raw = str(row?.mobile, 24)?.replace(/[\s()-]/g, '') ?? '';
    const mobile = /^(?:\+91)?[6-9]\d{9}$/.test(raw)
      ? raw.startsWith('+91') ? raw : '+91' + raw : null;
    return {
      source_row: Number.isSafeInteger(row?.source_row) && row.source_row > 0 && row.source_row <= 100000
        ? row.source_row : null,
      district: str(row?.district, 160),
      school_name: str(row?.school_name, 160),
      full_name: str(row?.full_name, 160),
      mobile,
      expected_school_code: str(row?.expected_school_code, 80),
    };
  });
}

export function createGurukulamAdminDraftRouter({ getClient, isAdmin }) {
  const router = Router();
  router.use((req, res, next) => {
    if (!req.profile?.id || req.profile.is_active !== true || req.profile.web_access_enabled === false || !isAdmin(req.profile)) {
      return res.status(403).json({ message: 'Platform admin access is required.' });
    }
    next();
  });
  const handle = (action) => async (req, res) => {
    try {
      const p_input = parseGurukulamAdminDraft(action, req.body);
      const { data, error } = await getClient().rpc('gurukulam_admin_draft', { p_action: action, p_actor: req.profile.id, p_input });
      if (error) {
        if (error.code === '23505') return res.status(409).json({ message: 'This mobile number is already registered to a different Gurukulam school.' });
        if (['22023','23514'].includes(error.code)) return res.status(400).json({ message: 'The Gurukulam school, role or employee is not eligible.' });
        return res.status(503).json({ message: 'Gurukulam draft storage is not ready.' });
      }
      res.json(data);
    } catch (error) {
      res.status(error.status === 400 ? 400 : 503).json({ message: error.status === 400 ? error.message : 'Gurukulam draft storage is not ready.' });
    }
  };
  const bulk = (commit) => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const { data, error } = await getClient().rpc('gurukulam_bulk_principal_drafts', {
        p_actor: req.profile.id, p_commit: commit, p_rows: parseGurukulamBulkCandidates(req.body),
      });
      if (error) {
        if (error.code === '22023') return res.status(400).json({ message: 'Check the uploaded candidate rows.' });
        if (error.code === '42501') return res.status(403).json({ message: 'Platform admin access is required.' });
        return res.status(503).json({ message: 'Gurukulam bulk draft storage is not ready.' });
      }
      res.json(data);
    } catch (error) {
      res.status(error.status === 400 ? 400 : 503).json({
        message: error.status === 400 ? error.message : 'Gurukulam bulk draft storage is not ready.',
      });
    }
  };
  router.post('/principals/preview', bulk(false));
  router.post('/principals/commit', bulk(true));
  router.get('/schools', handle('schools'));
  router.post('/principal', handle('principal'));
  router.post('/employees/validate', handle('validate_employee'));
  router.post('/employees', handle('save_employee'));
  return router;
}
