import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { authenticatedApiRequest } from '../../services/api.js';
import { checklistCalendar, checklistDate, isChecklistMonth } from '../../utils/gurukulamChecklistCalendar.js';
import { gurukulamChecklistMapsUrl, gurukulamChecklistPath } from '../../utils/gurukulamWebWorkspace.js';
import { gurukulamChecklistDemoVisit as sampleVisit } from './gurukulamVisitChecklistDemo.js';
import './gurukulamTicketing.css';

const api = '/api/client-ticketing/gurukulam/head-office/visit-checklist-dashboard';
const localTime = new Intl.DateTimeFormat('en-IN', {timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'});
const dayFormat = new Intl.DateTimeFormat('en-IN', {timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short'});
const monthFormat = new Intl.DateTimeFormat('en-IN', {timeZone: 'UTC', month: 'long', year: 'numeric'});
const answers = {yes: 'Yes', no: 'No', not_applicable: 'Not applicable'};
const demoSchool = {code: sampleVisit.school_code, name: sampleVisit.school};
const formatTime = (value) => value && Number.isFinite(Date.parse(value)) ? localTime.format(new Date(value)) + ' IST' : '—';

function checklistLink(month, school) {
  const query = new URLSearchParams({month});
  if (school) query.set('school', school);
  return gurukulamChecklistPath + '&' + query;
}

function Visit({visit, demo}) {
  const map = gurukulamChecklistMapsUrl(visit.latitude, visit.longitude);
  return <article className="rounded-lg border border-slate-200 p-3">
    <p><strong>{visit.officer}</strong> · {formatTime(visit.submitted_at)}</p>
    {map && <p className="mt-1">
      <a href={map} target="_blank" rel="noopener noreferrer" className="font-mono font-semibold text-blue-700 underline">
        {visit.latitude.toFixed(6)}, {visit.longitude.toFixed(6)}
      </a> <span className="text-xs text-slate-600">{demo ? 'Sample pin' : 'GPS captured ' + formatTime(visit.captured_at)}</span>
    </p>}
    <details className="mt-2">
      <summary className="cursor-pointer font-semibold">View {visit.questions.length} checklist answers</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-6">
        {visit.questions.map((q) => <li key={q.key}>{q.label}: <strong>{answers[visit.answers[q.key]] || '—'}</strong></li>)}
      </ol>
    </details>
  </article>;
}

export default function GurukulamVisitChecklist({previewOnly = false}) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [response, setResponse] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const schoolCode = params.get('school') || '';
  const today = checklistDate();
  const requestedMonth = params.get('month');
  const month = isChecklistMonth(requestedMonth) ? requestedMonth : today.slice(0, 7);
  const demoVisit = previewOnly && schoolCode === demoSchool.code;
  const requestKey = JSON.stringify([previewOnly, schoolCode, month, refresh]);
  const current = response?.key === requestKey ? response : null;
  useEffect(() => {
    if (demoVisit) return undefined;
    const controller = new AbortController();
    const q = new URLSearchParams({mode: previewOnly ? 'demo' : 'live'});
    if (schoolCode && !previewOnly) {
      q.set('school_code', schoolCode);
      q.set('month', month);
    }
    async function load() {
      const {data} = await authenticatedApiRequest({url: api + '?' + q, signal: controller.signal});
      if (schoolCode && !previewOnly && !Array.isArray(data?.submissions)) throw new Error('Invalid visit response.');
      if ((!schoolCode || previewOnly) && !Array.isArray(data?.schools)) throw new Error('Invalid school response.');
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
  const visits = demoVisit ? [sampleVisit] : current?.data?.submissions || [];
  const days = checklistCalendar(month, visits);
  const displayedSchools = schools.filter((s) =>
    [s.name,s.code,s.district].some((value) => String(value || '').toLowerCase().includes(search.trim().toLowerCase())));
  function selectMonth(value) {
    if (!isChecklistMonth(value)) return;
    const next = new URLSearchParams(params);
    next.set('view', 'checklist');
    next.set('month', value);
    setParams(next);
  }
  return <section className="gk-page">
    <header className="flex flex-wrap items-start justify-between gap-4 pb-4">
      <div>
        {schoolCode && <Link to={checklistLink(month)} className="font-semibold text-blue-700 underline">← All schools</Link>}
        <h1 className="text-2xl font-bold text-slate-900">{school?.name || 'Gurukulam Checklist'}</h1>
        <p className="text-sm text-slate-600">{schoolCode ? 'Day-wise school checklists' : 'Select a school to see its day-wise checklists.'}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">Month
          <input type="month" value={month} onChange={(event) => selectMonth(event.target.value)}
            className="ml-2 rounded-lg border border-slate-300 bg-white p-2" />
        </label>
        {!demoVisit && <button className="gk-button" type="button" onClick={() => setRefresh((value) => value + 1)}>Refresh</button>}
      </div>
    </header>
    {previewOnly && <p role="status" className="gk-card mb-4 p-4">
      <strong>DEMO ONLY:</strong> Real FO submissions are off. Only Maple Grove has a fictional sample visit and Maps pin.
    </p>}
    {!demoVisit && !current && <p role="status">Loading {schoolCode ? 'school checklists' : 'schools'}…</p>}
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
        to={checklistLink(month,demoSchool.code)}>{demoSchool.name}</Link> · Sample visit</p>}
      {current?.data && <div className="gk-card overflow-x-auto"><table className="min-w-full text-left text-sm">
        <caption className="sr-only">Gurukulam school roster</caption>
        <thead className="border-b"><tr>{['School','District',previewOnly ? 'Roster reference' : 'School code'].map((h) =>
          <th scope="col" key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
        <tbody>{displayedSchools.map((s) => <tr key={s.code} className="border-b">
          <th scope="row" className="px-4 py-3"><Link to={checklistLink(month,s.code)}
            className="font-semibold text-blue-700 underline">{s.name}</Link></th>
          <td className="px-4 py-3">{s.district || '—'}</td><td className="px-4 py-3">{s.code}</td>
        </tr>)}</tbody>
      </table>{!displayedSchools.length && <p className="p-4">No schools match your search.</p>}</div>}
    </>}
    {schoolCode && !school && current?.data && <p role="alert" className="gk-error">School not found in this roster.</p>}
    {school && <div className="gk-card overflow-x-auto">
      <h2 className="p-4 text-lg font-semibold">{monthFormat.format(new Date(month + '-01T00:00:00Z'))}</h2>
      <table className="min-w-full text-left text-sm">
        <caption className="sr-only">Date-wise checklist submissions for {school.name}</caption>
        <thead className="border-b"><tr><th scope="col" className="px-4 py-3">Date</th>
          <th scope="col" className="px-4 py-3">Checklist submissions</th></tr></thead>
        <tbody>{days.map(({date,visits: daily}) => <tr key={date} className="border-b align-top">
          <th scope="row" className="whitespace-nowrap px-4 py-3">{dayFormat.format(new Date(date + 'T00:00:00Z'))}</th>
          <td className="space-y-2 px-4 py-3">{daily.length ? daily.map((visit) =>
            <Visit key={visit.id} visit={visit} demo={previewOnly} />) : <span className="text-slate-600">
              {date > today ? 'Upcoming' : previewOnly ? 'No demo submission' : 'No checklist submitted'}
            </span>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
