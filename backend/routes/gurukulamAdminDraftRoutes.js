import { Router } from 'express';

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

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
  return router;
}
