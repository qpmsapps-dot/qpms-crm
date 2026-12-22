import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { authenticatedApiRequest } from '../../services/api.js';
import { checklistDate, checklistSubmittedVisits, checklistVisitSummary, isChecklistMonth } from '../../utils/gurukulamChecklistCalendar.js';
import { gurukulamChecklistMapsUrl, gurukulamChecklistPath } from '../../utils/gurukulamWebWorkspace.js';
import { gurukulamChecklistDemoVisit as sampleVisit } from './gurukulamVisitChecklistDemo.js';
import './gurukulamTicketing.css';

const api = '/api/client-ticketing/gurukulam/head-office/visit-checklist-dashboard';
const localTime = new Intl.DateTimeFormat('en-IN', {timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'});
const monthFormat = new Intl.DateTimeFormat('en-IN', {timeZone: 'UTC', month: 'long', year: 'numeric'});
const answers = {yes: 'Yes', no: 'No', not_applicable: 'Not applicable'};
const demoSchool = {code: sampleVisit.school_code, name: sampleVisit.school};
const formatTime = (value) => value && Number.isFinite(Date.parse(value)) ? localTime.format(new Date(value)) + ' IST' : '—';

function checklistLink(month, school, visitId, demo = false) {
  const query = new URLSearchParams({month});
  if (school) query.set('school', school);
  if (visitId) query.set('visit', visitId);
  if (demo) query.set('demo','1');
  return gurukulamChecklistPath + '&' + query;
}

const answerStyle = {
  yes: 'bg-emerald-50 text-emerald-800',
  no: 'bg-rose-50 text-rose-800',
  not_applicable: 'bg-slate-100 text-slate-700',
};
const mapStyle = 'inline-flex rounded-md border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50';
const actionStyle = 'inline-flex rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800';

function AnswerCounts({summary}) {
  return <div className="flex flex-wrap gap-2" aria-label="Checklist answer totals">
    {Object.entries(answers).map(([key, label]) => <span key={key}
      className={'rounded-full px-3 py-1 text-xs font-semibold ' + answerStyle[key]}>
      {summary[key]} {key === 'not_applicable' ? 'N/A' : label}
    </span>)}
  </div>;
}

function MapLink({visit, demo}) {
  const map = gurukulamChecklistMapsUrl(visit.latitude, visit.longitude);
  return map && <a href={map} target="_blank" rel="noopener noreferrer" className={mapStyle}
    aria-label={demo ? 'Open sample pin in Google Maps (new tab)' : 'Open visit location in Google Maps (new tab)'}>
    Open in Maps
  </a>;
}

function VisitCard({visit, demo, month, schoolCode}) {
  const summary = checklistVisitSummary(visit);
  return <article className="gk-card p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h3 className="font-bold text-slate-900">{formatTime(visit.submitted_at)}</h3>
        <p className="text-sm text-slate-600">{visit.officer}</p></div>
      <AnswerCounts summary={summary} />
    </div>
    {summary.issues.length > 0 && <p className="mt-3 text-sm text-slate-700">
      <strong>Needs attention: </strong>{summary.issues.slice(0, 3).join(', ')}
      {summary.issues.length > 3 ? ' +' + (summary.issues.length - 3) + ' more' : ''}
    </p>}
    <div className="mt-4 flex flex-wrap gap-2">
      <Link className={actionStyle} to={checklistLink(month, schoolCode, visit.id, demo)}>View checklist</Link>
      <MapLink visit={visit} demo={demo} />
    </div>
  </article>;
}

function VisitDetail({visit, demo, month, schoolCode}) {
  const summary = checklistVisitSummary(visit);
  return <section className="gk-card p-5">
    <Link to={checklistLink(month, schoolCode, undefined, demo)} className="text-sm font-semibold text-blue-700 underline">← Back to school visits</Link>
    <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-bold text-slate-900">Checklist answers</h2>
        <p className="text-sm text-slate-700">{formatTime(visit.submitted_at)} · {visit.officer}</p></div>
      <AnswerCounts summary={summary} />
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <MapLink visit={visit} demo={demo} />
      {gurukulamChecklistMapsUrl(visit.latitude,visit.longitude) && <span className="text-sm font-mono text-slate-700">
        {visit.latitude.toFixed(6)}, {visit.longitude.toFixed(6)}{demo ? ' · Sample pin' : ''}
      </span>}
    </div>
    <ol className="mt-4 divide-y divide-slate-200 border-t border-slate-200">
      {(visit.questions || []).map((q, index) => {
        const answer = visit.answers?.[q.key];
        return <li key={q.key} className={'grid grid-cols-[1fr_auto] items-center gap-3 rounded px-3 py-3 text-sm ' +
          (answer === 'no' ? 'bg-rose-50/70' : '')}>
          <span>{index + 1}. {q.label}</span>
          <strong className={'rounded-full px-2.5 py-1 text-xs ' + (answerStyle[answer] || 'bg-slate-100 text-slate-700')}>
            {answers[answer] || '—'}
          </strong>
        </li>;
      })}
    </ol>
  </section>;
}

export default function GurukulamVisitChecklist({previewOnly = false}) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [response, setResponse] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const schoolCode = params.get('school') || '';
  const visitId = params.get('visit') || '';
  useEffect(() => { window.scrollTo(0, 0); }, [schoolCode, visitId]);
  const today = checklistDate();
  const requestedMonth = params.get('month');
  const month = isChecklistMonth(requestedMonth) ? requestedMonth : today.slice(0, 7);
  const demoVisit = previewOnly && schoolCode === demoSchool.code;
  const requestKey = JSON.stringify([previewOnly, schoolCode, month, refresh]);
  const current = response?.key === requestKey ? response : null;
  useEffect(() => {
    const controller = new AbortController();
    const q = new URLSearchParams({mode: demoVisit ? 'demo-visits' : previewOnly ? 'demo' : 'live'});
    if (schoolCode && !previewOnly) {
      q.set('school_code', schoolCode);
      q.set('month', month);
    }
    async function load() {
      const {data} = await authenticatedApiRequest({url: api + '?' + q, signal: controller.signal});
      if ((demoVisit || (schoolCode && !previewOnly)) && !Array.isArray(data?.submissions)) throw new Error('Invalid visit response.');
      if (!demoVisit && (!schoolCode || previewOnly) && !Array.isArray(data?.schools)) throw new Error('Invalid school response.');
      if (schoolCode && !previewOnly && data.has_more) {
        data.submissions = [...data.submissions];
        for (let offset = 50; ; offset += 50) {
          q.set('offset', String(offset));
          const {data: page} = await authenticatedApiRequest({url: api + '?' + q, signal: controller.signal});
          if (!Array.isArray(page?.submissions)) throw new Error('Invalid visit response.');
          data.submissions.push(...page.submissions);
          if (!page.has_more) break;
        }
      }
      if (!controller.signal.aborted) setResponse({key: requestKey, data});
    }
    load().catch((error) => {
      if (!controller.signal.aborted) setResponse({key: requestKey, error: error.response?.data?.message || 'Could not load the school checklist. Try refreshing.'});
    });
    return () => controller.abort();
  }, [demoVisit, month, previewOnly, requestKey, schoolCode]);

  const schools = current?.data?.schools || [];
  const school = demoVisit ? demoSchool : previewOnly
    ? schools.find((s) => s.code === schoolCode) : current?.data?.school;
  const visits = demoVisit ? [sampleVisit,...(current?.data?.submissions || [])] : current?.data?.submissions || [];
  const submissions = checklistSubmittedVisits(month, visits);
  const chosenVisit = visitId ? submissions.find((visit) => visit.id === visitId) : null;
  const displayedSchools = schools.filter((s) =>
    [s.name,s.code,s.district].some((value) => String(value || '').toLowerCase().includes(search.trim().toLowerCase())));
  function selectMonth(value) {
    if (!isChecklistMonth(value)) return;
    const next = new URLSearchParams(params);
    next.set('view', 'checklist');
    next.set('month', value);
    next.delete('visit');
    setParams(next);
  }
  return <section className="gk-page">
    <header className="flex flex-wrap items-start justify-between gap-4 pb-4">
      <div>
        {schoolCode && <Link to={checklistLink(month, undefined, undefined, previewOnly)} className="font-semibold text-blue-700 underline">← All schools</Link>}
        <h1 className="text-2xl font-bold text-slate-900">{school?.name || 'Gurukulam Checklist'}</h1>
        <p className="text-sm text-slate-600">{schoolCode ? 'Submitted checklists for the selected month' : 'Select a school to see its day-wise checklists.'}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">Month
          <input type="month" value={month} onChange={(event) => selectMonth(event.target.value)}
            className="ml-2 rounded-lg border border-slate-300 bg-white p-2" />
        </label>
        <button className="gk-button" type="button" onClick={() => setRefresh((value) => value + 1)}>Refresh</button>
      </div>
    </header>
    {previewOnly && <p role="status" className="gk-card mb-4 p-4">
      <strong>DEMO ONLY:</strong> This view contains demonstration data only. Maple Grove includes a fictional sample pin and mobile demo submissions. Mobile demo submissions do not capture GPS or record actual school visits.
    </p>}
    {!current && <p role="status">Loading {schoolCode ? 'school checklists' : 'schools'}…</p>}
    {current?.error && <p role="alert" className="gk-error">{current.error}</p>}
    {!schoolCode && <>
      <div className="gk-card mb-4 flex flex-wrap items-center gap-3 p-4">
        <label className="font-semibold text-sm">Find a school
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder="Name, reference or district" className="ml-2 rounded-lg border border-slate-300 p-2" />
        </label>
        {current?.data && <span className="text-sm">{displayedSchools.length} of {schools.length} schools</span>}
      </div>
      {previewOnly && <p className="gk-card mb-3 p-4"><Link className="font-semibold text-blue-700 underline"
        to={checklistLink(month,demoSchool.code,undefined,true)}>{demoSchool.name}</Link> · Sample and demo submissions</p>}
      {current?.data && <div className="gk-card overflow-x-auto"><table className="min-w-full text-left text-sm">
        <caption className="sr-only">Gurukulam school roster</caption>
        <thead className="border-b"><tr>{['School','District',previewOnly ? 'Roster reference' : 'School code'].map((h) =>
          <th scope="col" key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
        <tbody>{displayedSchools.map((s) => <tr key={s.code} className="border-b">
          <th scope="row" className="px-4 py-3"><Link to={checklistLink(month,s.code,undefined,previewOnly)}
            className="font-semibold text-blue-700 underline">{s.name}</Link></th>
          <td className="px-4 py-3">{s.district || '—'}</td><td className="px-4 py-3">{s.code}</td>
        </tr>)}</tbody>
      </table>{!displayedSchools.length && <p className="p-4">No schools match your search.</p>}</div>}
    </>}
    {schoolCode && !school && current?.data && <p role="alert" className="gk-error">School not found in this roster.</p>}
    {school && visitId && (chosenVisit ?
      <VisitDetail visit={chosenVisit} demo={previewOnly} month={month} schoolCode={schoolCode} /> :
      <section className="gk-card p-4"><p role="alert">This checklist was not found in the selected month.</p>
        <Link className="font-semibold text-blue-700 underline" to={checklistLink(month, schoolCode, undefined, previewOnly)}>Back to school visits</Link>
      </section>)}
    {school && !visitId && <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{monthFormat.format(new Date(month + '-01T00:00:00Z'))}</h2>
        <span className="text-sm text-slate-600">{submissions.length} submitted {submissions.length === 1 ? 'visit' : 'visits'}</span>
      </div>
      {submissions.length === 0 ? <p className="gk-card p-4">No checklists submitted this month.</p> :
        <div className="space-y-3">{submissions.map((visit) =>
          <VisitCard key={visit.id} visit={visit} demo={previewOnly} month={month} schoolCode={schoolCode} />)}</div>}
    </section>}
  </section>;
}
