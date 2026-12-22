import { useEffect, useState } from 'react';
import { Building2, CircleDot, Clock3, MapPin, Navigation, RefreshCw, Users } from 'lucide-react';
import { authenticatedApiRequest } from '../../services/api.js';
import {
  gurukulamFoTrackingApi, gurukulamTrackingDate, readTrackingOfficers, trackingStates,
} from '../../utils/gurukulamFoTracking.js';
import './gurukulamTicketing.css';
import './gurukulamFoTracking.css';
import SchoolPinReview from './GurukulamSchoolPinReview.jsx';

const timeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit',
});
const time = (value) => value && Number.isFinite(Date.parse(value))
  ? timeFormatter.format(new Date(value)) + ' IST' : '—';

function CountCard({ name, count, tone, icon: Icon }) {
  return <div className="gk-track-card">
    <span className={'gk-track-counter-icon gk-track-' + tone}><Icon size={19} aria-hidden="true" /></span>
    <div><span className="gk-track-muted">{name}</span><strong>{count}</strong></div>
  </div>;
}

function VisitHistory({ officer }) {
  if (!officer.school_visits.length) return <span className="gk-track-muted">No school visits recorded</span>;
  return <details className="gk-track-visits">
    <summary>{officer.school_visits.length} {officer.school_visits.length === 1 ? 'school visit' : 'school visits'}</summary>
    <ul>{officer.school_visits.map((visit) => <li key={visit.id}>
      <div className="gk-track-visit-title">
        <Building2 size={15} aria-hidden="true" /><strong>{visit.school}</strong>
        <span className={'gk-track-badge gk-track-' + (visit.checked_out_at || visit.interrupted_at ? 'neutral' : 'duty')}>
          {visit.checked_out_at ? 'Checked out' : visit.interrupted_at || officer.status==='ended' ? 'Missed checkout' : 'Checked in'}
        </span>
      </div>
      <dl>
        <div><dt>Check in</dt><dd>{time(visit.checked_in_at)}</dd></div>
        <div><dt>Check out</dt><dd>{visit.checked_out_at ? time(visit.checked_out_at) : 'Not recorded'}</dd></div>
      </dl>
      <div className="gk-track-meta">Checklist: {visit.checklist_submitted===true ? 'Submitted' : visit.checklist_submitted===false ? 'Not submitted' : 'Not verified'}</div>
    </li>)}</ul>
  </details>;
}

function TrackingTable({ officers }) {
  return <div className="gk-track-table-wrap">
    <table className="gk-track-table">
      <caption className="sr-only">Gurukulam Field Officer duty and school visits</caption>
      <thead><tr>
        <th scope="col">Field Officer</th><th scope="col">Duty status</th>
        <th scope="col">Measured duty KM</th><th scope="col">Last reported location</th><th scope="col">School visits</th>
      </tr></thead>
      <tbody>{officers.map((officer) => <tr key={officer.id}>
        <th scope="row">{officer.name}{!officer.tracking_enabled && <div className="gk-track-meta">Not enrolled in pilot</div>}</th>
        <td>
          <span className={'gk-track-badge gk-track-' + ({ not_started: 'neutral', on_duty: 'duty', ended: 'ended' }[officer.status])}>
            <CircleDot size={12} aria-hidden="true" />{trackingStates[officer.status]}
          </span>
          {officer.started_at && <div className="gk-track-meta">Start Day: {time(officer.started_at)}</div>}
          {officer.ended_at && <div className="gk-track-meta">End Day: {time(officer.ended_at)}</div>}
          {officer.restart_count > 0 && <div className="gk-track-meta">Restarted {officer.restart_count} time(s) · daily KM retained</div>}
        </td>
        <td>
          {officer.status==='not_started' ? <span className="gk-track-muted">Not started</span> : <>
            {officer.measured_km!==null && <strong>{officer.measured_km.toFixed(2)} km</strong>}
            {officer.distance_status==='partial' && <div className="gk-track-meta">Incomplete GPS coverage</div>}
            {officer.distance_status==='pending' && <div className="gk-track-meta">Distance unavailable / pending</div>}
            {officer.distance_status==='measured' && officer.measured_km===null && <span className="gk-track-muted">Distance unavailable</span>}
          </>}
        </td>
        <td>
          {officer.last_location ? <>
            <div className="gk-track-coordinates">
              <MapPin size={15} aria-hidden="true" />
              <a className="text-blue-700 underline" target="_blank" rel="noopener noreferrer" href={'https://www.google.com/maps/search/?' + new URLSearchParams({api:'1', query:officer.last_location.latitude+','+officer.last_location.longitude})}>{officer.last_location.latitude.toFixed(6)}, {officer.last_location.longitude.toFixed(6)}</a>
            </div>
            <div className="gk-track-meta">Recorded at {time(officer.last_location.recorded_at)}</div>
          </> : <span className="gk-track-muted">No location reported</span>}
        </td>
        <td><VisitHistory officer={officer} /></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export default function GurukulamFoTrackingPage() {
  const [date, setDate] = useState(gurukulamTrackingDate);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const requestKey = date + ':' + revision;
  const current = result?.key === requestKey ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    const parameters = new URLSearchParams({ date });
    authenticatedApiRequest({ url: gurukulamFoTrackingApi + '?' + parameters, signal: controller.signal })
      .then(({ data }) => {
        const officers = readTrackingOfficers(data);
        if (!controller.signal.aborted) setResult({ key: requestKey, officers });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const statusCode = error.response?.status;
        setResult({
          key: requestKey,
          error: statusCode === 401 || statusCode === 403
            ? 'You do not have access to view Gurukulam FO tracking.'
            : 'Could not load Gurukulam FO tracking. Refresh to retry.',
        });
      });
    return () => controller.abort();
  }, [date, requestKey]);

  const officers = current?.officers ?? [];
  const needle = query.trim().toLowerCase();
  const visible = officers.filter((officer) => (!status || officer.status === status)
    && (!needle || officer.name.toLowerCase().includes(needle)
      || officer.school_visits.some((visit) => visit.school.toLowerCase().includes(needle))));

  return <div className="gk-surface gk-track-surface">
    <section className="gk-page gk-track-page">
      <header className="gk-track-header">
        <div>
          <div className="gk-track-kicker"><Navigation size={14} aria-hidden="true" /> AP Gurukulam</div>
          <h1>Gurukulam FO Tracking</h1>
          <p>Read-only monitoring of Start Day, End Day and school check-ins. Only enrolled officers can record GPS during the pilot.</p>
        </div>
        <button className="gk-button" type="button" onClick={() => setRevision((value) => value + 1)}>
          <RefreshCw size={15} aria-hidden="true" />Refresh
        </button>
      </header>

      <SchoolPinReview revision={revision} onVerified={() => setRevision(value => value + 1)} />
      {!current && <p className="gk-track-message" role="status">Loading Field Officers…</p>}
      {current?.error && <p className="gk-error" role="alert">{current.error}</p>}
      {current?.officers && <div className="gk-track-metrics" aria-label="Duty summary">
        <CountCard name="Field Officers" count={officers.length} tone="total" icon={Users} />
        <CountCard name="Not started" count={officers.filter((entry) => entry.status === 'not_started').length} tone="neutral" icon={Clock3} />
        <CountCard name="On duty" count={officers.filter((entry) => entry.status === 'on_duty').length} tone="duty" icon={Navigation} />
        <CountCard name="Ended" count={officers.filter((entry) => entry.status === 'ended').length} tone="ended" icon={CircleDot} />
      </div>}

      <div className="gk-track-filters">
        <label>Report date (IST)
          <input className="gk-select" type="date" max={gurukulamTrackingDate()} value={date}
            onChange={({ target }) => { if (target.value && target.validity.valid) setDate(target.value); }} />
        </label>
        <label>Duty status
          <select className="gk-select" value={status} onChange={({ target }) => setStatus(target.value)}>
            <option value="">All statuses</option>
            {Object.entries(trackingStates).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>Find an officer or school
          <input className="gk-select" type="search" placeholder="Search by name" value={query}
            onChange={({ target }) => setQuery(target.value)} />
        </label>
      </div>

      {current?.officers && (visible.length ? <TrackingTable officers={visible} /> :
        <p className="gk-track-message" role="status">
          {officers.length ? 'No Field Officers match these filters.' : 'No Field Officers were returned for this date.'}
        </p>)}
      <p className="gk-track-footnote">
        Location is the last recorded point, not a live position. Distance is measured during duty only; GPS gaps are not interpolated. Checkout requires a submitted checklist for the same visit.
      </p>
    </section>
  </div>;
}
