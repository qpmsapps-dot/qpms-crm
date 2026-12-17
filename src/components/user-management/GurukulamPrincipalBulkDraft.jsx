import { useState } from 'react';
import { gurukulamAdminDraft } from '../../services/api.js';

const statusLabels = {
  ready: 'Ready to save', saved: 'Draft saved', already_saved: 'Already saved',
  invalid_row: 'Invalid candidate data', duplicate_source_row: 'Duplicate source row',
  duplicate_mobile: 'Duplicate mobile', school_not_found: 'School not found',
  ambiguous_school: 'Multiple school matches', duplicate_school: 'Multiple candidates for one school',
  existing_draft_conflict: 'Conflicts with existing draft', review_required: 'Match changed or not previewed',
};

export default function GurukulamPrincipalBulkDraft({ busy: inviteBusy }) {
  const [candidates, setCandidates] = useState([]);
  const [held, setHeld] = useState(0);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const ready = rows.filter(row => row.status === 'ready');

  async function selectFile(event) {
    const file = event.target.files?.[0];
    const input = event.target;
    setCandidates([]); setRows([]); setHeld(0); setError(''); setNotice('');
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > 262144) throw new Error('Select a roster JSON file no larger than 256 KB.');
      let value;
      try { value = JSON.parse(await file.text()); } catch { throw new Error('The selected file is not valid JSON.'); }
      if (!Array.isArray(value?.candidates) || value.candidates.length < 1 || value.candidates.length > 250) {
        throw new Error('The JSON needs a candidates array of 1 to 250 rows.');
      }
      const list = value.candidates.map(row => ({
        source_row: row?.source_row, district: row?.district, school_name: row?.school_name,
        full_name: row?.full_name, mobile: row?.mobile,
      }));
      if (list.some(row => [row.district, row.school_name, row.full_name, row.mobile]
        .some(value => typeof value === 'string' && value.length > 160))) {
        throw new Error('One or more candidate fields exceed the allowed length.');
      }
      setCandidates(list);
      setHeld(Array.isArray(value.review) ? value.review.length : 0);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); input.value = ''; }
  }

  async function run(commit) {
    if (busy || inviteBusy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const approved = new Map(ready.map(row => [row.source_row, row.school_code]));
      const list = commit ? candidates.map(row => ({
        ...row, expected_school_code: approved.get(row.source_row) ?? null,
      })) : candidates;
      const data = await gurukulamAdminDraft(commit ? 'principals/commit' : 'principals/preview', { candidates: list });
      setRows(data.rows || []);
      if (commit) {
        setNotice(((data.rows || []).filter(row => row.status === 'saved').length) + ' new drafts saved. No accounts, invites or OTPs were sent.');
      }
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <section className="rounded-xl border border-slate-200 p-4" aria-label="Bulk Gurukulam principal drafts">
      <h3 className="text-sm font-bold text-slate-950">Bulk principal drafts</h3>
      <p className="mt-1 text-sm text-slate-600">Choose the private onboarding JSON. Only unique district and school matches can be saved. This does not enable access or send invitations or OTPs.</p>
      <label className="mt-3 block text-sm font-semibold">
        Roster JSON
        <input className="mt-1 block w-full text-sm" type="file" accept=".json,application/json" onChange={selectFile} disabled={busy || inviteBusy} />
      </label>
      {candidates.length > 0 && <p className="mt-2 text-sm">{candidates.length} candidates loaded; {held} review rows excluded.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50" type="button" disabled={busy || inviteBusy || !candidates.length} onClick={() => run(false)}>Preview roster</button>
        <button className="rounded-lg bg-qpms-600 px-3 py-2 text-sm text-white disabled:opacity-50" type="button" disabled={busy || inviteBusy || !ready.length} onClick={() => run(true)}>Save {ready.length} ready drafts</button>
      </div>
      {busy && <p className="mt-2 text-sm" role="status">Working…</p>}
      {error && <p className="mt-2 text-sm text-rose-700" role="alert">{error}</p>}
      {notice && <p className="mt-2 text-sm" role="status">{notice}</p>}
      {rows.length > 0 && (
        <div className="mt-3 max-h-56 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead><tr><th scope="col">Source row</th><th scope="col">School code</th><th scope="col">Status</th></tr></thead>
            <tbody>{rows.map((row, index) => (
              <tr className="border-t border-slate-200" key={index}>
                <td>{row.source_row ?? '–'}</td><td>{row.school_code ?? '–'}</td><td>{statusLabels[row.status] ?? 'Needs review'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
