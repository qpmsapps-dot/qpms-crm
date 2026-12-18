const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Routers supply a server-derived digest and scope, never a school or actor from the request.
export function mountGurukulamClientReview(router, prefix, { serviceClient, authorize, onError }) {
  const call = async (req, res, action, input = {}, photo = false) => {
    const scope = authorize(req, res);
    if (!scope) return;
    const result = await serviceClient.rpc('gurukulam_client_review', {
      ...scope, p_action: action, p_input: input,
    });
    if (result.error) return onError(res, result.error);
    if (photo) return res.set('X-Content-Type-Options', 'nosniff')
      .type('image/jpeg').send(Buffer.from(result.data, 'base64'));
    return res.json(result.data);
  };
  const base = prefix + '/review';
  const forTicket = (req, res, action, options = {}, photo = false) => {
    if (!UUID.test(req.params.id || '')) return res.status(400).json({ message: 'Invalid ticket ID.' });
    return call(req, res, action, { id: req.params.id, ...options }, photo);
  };
  router.get(base + '/history', (req, res) => {
    const { tab } = req.query;
    const offset = Number(req.query.offset ?? 0);
    if (!['closed', 'pending'].includes(tab) || !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483597) {
      return res.status(400).json({ message: 'Invalid ticket history page.' });
    }
    return call(req, res, 'history', { tab, offset });
  });
  router.get(base + '/tickets/:id', (req, res) => forTicket(req, res, 'detail'));
  router.get(base + '/tickets/:id/photo/:kind', (req, res) => {
    const { kind } = req.params;
    if (!['before', 'after'].includes(kind)) return res.status(404).json({ message: 'Photo not found.' });
    return forTicket(req, res, 'evidence', { kind }, true);
  });
  router.post(base + '/tickets/:id/confirm', (req, res) => forTicket(req, res, 'confirm'));
  router.get(base + '/supplies', (req, res) => call(req, res, 'supplies-list'));
  router.post(base + '/supplies', (req, res) => {
    const { month, status } = req.body ?? {};
    if (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])-01$/.test(month)
        || !['received', 'not_received'].includes(status)) {
      return res.status(400).json({ message: 'Choose a supplies status for an available month.' });
    }
    return call(req, res, 'supplies-submit', { month, status });
  });
}
