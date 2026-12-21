import { useEffect, useState } from 'react';
import { authenticatedApiRequest } from '../../services/api.js';
import { gurukulamChecklistDemoVisit } from './gurukulamVisitChecklistDemo.js';
import { gurukulamChecklistMapsUrl } from '../../utils/gurukulamWebWorkspace.js';
import './gurukulamTicketing.css';

const api = '/api/client-ticketing/gurukulam/head-office/visit-checklist';
const localTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
});
const formatTime = (date) => date && Number.isFinite(Date.parse(date))
  ? localTime.format(new Date(date)) + ' IST' : '—';
const displayAnswer = { yes: 'Yes', no: 'No', not_applicable: 'Not applicable' };
const coordinate = (number) => Number.isFinite(number) ? number.toFixed(6) : '—';

export default function GurukulamVisitChecklist({ previewOnly = false }) {
  const [showDemo, setShowDemo] = useState(false);
  const demo = previewOnly || (import.meta.env.DEV && showDemo);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const requestKey = offset + ':' + revision;
  const current = demo ? { data: { submissions: [gurukulamChecklistDemoVisit], has_more: false } }
    : response?.requestKey === requestKey ? response : null;
  const reload = () => { setOffset(0); setRevision((value) => value + 1); };
  useEffect(() => {
    if (demo) return undefined;
    const controller = new AbortController();
    authenticatedApiRequest({ url: api + '?offset=' + offset, signal: controller.signal })
      .then(({ data }) => {
        if (!Array.isArray(data?.submissions)) throw new Error('Invalid checklist response.');
        if (!controller.signal.aborted) setResponse({ requestKey, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setResponse({ requestKey, error: error.response?.data?.message || 'Could not load checklist submissions.' });
        }
      });
    return () => controller.abort();
  }, [demo, offset, requestKey]);
  return <section className="gk-page">
    <header className="flex flex-wrap items-start justify-between gap-4 pb-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Gurukulam Checklist</h1>
        <p className="text-sm text-slate-600">{demo ? 'Preview how submitted school visits will appear.' : 'Read-only site visit submissions for authorised schools.'}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {import.meta.env.DEV && !previewOnly && <button className="gk-button" type="button" aria-pressed={demo}
          onClick={() => { setOffset(0); setShowDemo(!demo); }}>
          {demo ? 'Back to real visits' : 'Preview mock visit'}
        </button>}
        {!demo && <button className="gk-button" type="button" onClick={reload}>Refresh</button>}
      </div>
    </header>
    {demo && <p role="status" className="gk-card mb-4 p-4">
      <strong>DEMO ONLY:</strong> The visit and answers are fictional. The pin is an example supplied for the meeting, not a recorded FO location.
    </p>}
    {!current && <p role="status">Loading checklist submissions…</p>}
    {current?.error && <p role="alert" className="gk-error">{current.error}</p>}
    {current?.data?.submissions.length === 0 && <p className="gk-card p-4">No checklist submissions on this page.</p>}
    {current?.data?.submissions.length > 0 && <div className="gk-card overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <caption className="sr-only">Gurukulam school visit submissions</caption>
        <thead className="border-b border-slate-200 text-xs text-slate-600">
          <tr>{['School','Field Officer','Submitted','GPS at submission','Checklist answers'].map((column) =>
            <th key={column} scope="col" className="px-4 py-3">{column}</th>)}</tr>
        </thead>
        <tbody>{current.data.submissions.map((visit) => {
          const mapsUrl = gurukulamChecklistMapsUrl(visit.latitude, visit.longitude);
          return <tr key={visit.id} className="border-b border-slate-200 align-top">
          <th scope="row" className="px-4 py-3 font-semibold">{visit.school}</th>
          <td className="px-4 py-3">{visit.officer}</td>
          <td className="px-4 py-3">{formatTime(visit.submitted_at)}</td>
          <td className="px-4 py-3">
            {mapsUrl ? <a href={mapsUrl} target="_blank" rel="noopener noreferrer"
              className="whitespace-nowrap font-mono font-semibold text-blue-700 underline"
              aria-label={demo ? 'Open sample location in Google Maps (new tab)' : 'Open submitted location in Google Maps (new tab)'}>
              {coordinate(visit.latitude)}, {coordinate(visit.longitude)}
            </a> : <span>—</span>}
            <div className="text-xs text-slate-600">{formatTime(visit.captured_at)} · ±{Math.ceil(visit.accuracy_m)} m</div>
          </td>
          <td className="px-4 py-3">
            <details open={demo || undefined}>
              <summary className="cursor-pointer font-semibold">View answers</summary>
              <dl className="mt-2 space-y-2">{visit.questions.map((question, index) => <div key={question.key}>
                <dt>{index + 1}. {question.label}</dt>
                <dd className="text-slate-600">{displayAnswer[visit.answers[question.key]] || '—'}</dd>
              </div>)}</dl>
            </details>
          </td>
        </tr>;
        })}</tbody>
      </table>
    </div>}
    {(offset > 0 || current?.data?.has_more) && <nav className="mt-4 flex gap-3" aria-label="Checklist report pages">
      <button type="button" className="gk-button" disabled={!current || offset === 0}
        onClick={() => setOffset((value) => Math.max(0, value - 50))}>Previous</button>
      <span className="self-center text-sm">Page {offset / 50 + 1}</span>
      <button type="button" className="gk-button" disabled={!current?.data?.has_more}
        onClick={() => setOffset((value) => value + 50)}>Next</button>
    </nav>}
  </section>;
}
