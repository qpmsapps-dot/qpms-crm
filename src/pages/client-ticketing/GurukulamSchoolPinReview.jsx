import { useEffect, useState } from 'react';
import { authenticatedApiRequest } from '../../services/api.js';
import { gurukulamFoTrackingApi } from '../../utils/gurukulamFoTracking.js';

export default function SchoolPinReview({revision, onVerified}) {
  const [result, setResult] = useState(null);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    authenticatedApiRequest({url: gurukulamFoTrackingApi + '/pending-sites', signal: controller.signal})
      .then(({data}) => {
        if (!controller.signal.aborted && Array.isArray(data?.sites)) setResult(data.sites);
      })
      .catch(() => { if (!controller.signal.aborted) setResult(null); });
    return () => controller.abort();
  }, [revision]);
  if (result === null) return null;
  const verify = async (site) => {
    if (saving || !window.confirm('Confirm this school pin is correct after checking the map.')) return;
    setSaving(site.school_code);
    setError('');
    try {
      await authenticatedApiRequest({url: gurukulamFoTrackingApi + '/verify-site', method: 'POST', data: {school_code: site.school_code}});
      onVerified();
    } catch (e) { setError(e.response?.data?.message || 'Could not verify the pin. Refresh and retry.'); }
    finally { setSaving(''); }
  };
  return <section className="gk-card p-4 mb-4">
    <h2 className="text-lg font-bold">School pin verification</h2>
    <p className="text-sm text-slate-600">Verify school GPS only after checking its physical location. This is separate from duty monitoring.</p>
    {error && <p role="alert" className="gk-error">{error}</p>}
    {!result.length && <p className="gk-track-muted">No pending school pins.</p>}
    {result.map(site => <article key={site.school_code} className="border-t border-slate-200 py-3">
      <strong>{site.school}</strong><p className="text-sm">{site.district} · GPS accuracy {site.accuracy_m} m</p>
      <div className="flex flex-wrap gap-2 mt-2">
        <a className="gk-button" target="_blank" rel="noopener noreferrer"
          href={'https://www.google.com/maps/search/?' + new URLSearchParams({api:'1', query:site.latitude+','+site.longitude})}>Open in Maps</a>
        <button type="button" className="gk-button" disabled={Boolean(saving)} onClick={() => verify(site)}>Verify school pin</button>
      </div>
    </article>)}
  </section>;
}

