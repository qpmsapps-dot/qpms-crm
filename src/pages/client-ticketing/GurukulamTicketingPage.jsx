import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CircleAlert, CircleCheck, ClipboardList, Eye, FileDown, Paperclip, RefreshCw } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useAuth } from '../../context/auth-context.js';
import { authenticatedApiRequest } from '../../services/api.js';
import { isPlatformAdmin } from '../../utils/authRoles.js';
import { isGurukulamTicketsOnly, isGurukulamChecklistView, isGurukulamChecklistMeetingDemo, gurukulamChecklistEnabled, gurukulamQueuePath } from '../../utils/gurukulamWebWorkspace.js';
import { downloadGurukulamTicketPdf } from './gurukulamTicketPdf.js';
import './gurukulamTicketing.css';
import GurukulamVisitChecklist from './GurukulamVisitChecklist.jsx';

export { gurukulamQueuePath };
export const gurukulamEnabled = import.meta.env.VITE_ENABLE_GURUKULAM_TICKETING === 'true';
export const isGurukulamHeadOffice = (user) =>
  (user?.rawRole || user?.role) === 'AP Gurukulam Head Office';
const API = '/api/client-ticketing/gurukulam/head-office';
const PAGE_SIZE = 50;
const routingLabels = {
  missing_fo: 'No FO mapping',
  inactive_fo: 'Inactive FO mapping',
  ambiguous_fo: 'Multiple active FO mappings',
  assignment_changed: 'FO mapping changed',
};

function useGurukulamHeadOfficeGate() {
  const { user } = useAuth();
  const id = gurukulamEnabled && (isGurukulamHeadOffice(user) || isGurukulamTicketsOnly(user) || isPlatformAdmin(user))
    && !user?.isDemoReadOnly ? user?.id : null;
  const [resolved, setResolved] = useState(null);
  useEffect(() => {
    if (!id) return undefined;
    const control = new AbortController();
    setResolved(null);
    authenticatedApiRequest({ url: `${API}/access`, signal: control.signal })
      .then(({ data }) => {
        if (!control.signal.aborted) setResolved({ id, allowed: data.allowed === true });
      })
      .catch(() => {
        if (!control.signal.aborted) setResolved({ id, allowed: false });
      });
    return () => control.abort();
  }, [id]);
  return {
    allowed: Boolean(id && resolved?.id === id && resolved.allowed),
    pending: Boolean(id && resolved?.id !== id),
  };
}

export function useGurukulamHeadOfficeAccess() {
  return useGurukulamHeadOfficeGate().allowed;
}


const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const statuses = { open: 'Open', accepted: 'In Progress', closed: 'Closed', cancelled: 'Cancelled', unassigned: 'Unassigned' };
const defaultFilters = { month: '', school: '', assignee: '', status: '' };
const istTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const istMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' });
const isSupply = (ticket) => ticket.area === 'Cleaning Supplies';
const statusOf = (ticket) => ticket.cancelled_at ? 'cancelled'
  : ticket.unassigned_reason && ['open', 'accepted'].includes(ticket.status) ? 'unassigned' : ticket.status;
const officer = (ticket) => ticket.unassigned_reason ? 'Unassigned' : ticket.assignee || '—';
const updates = (ticket) => ticket.cancelled_at || ticket.closed_at || ticket.accepted_at || ticket.created_at;
const evidenceKinds = (ticket) => ['before', 'after'].filter((kind) => ticket['has_' + kind] === true);
const evidenceUrl = (id, kind) => API + '/tickets/' + encodeURIComponent(id) + '/evidence/' + kind;

function monthKey(ticket) {
  // The shortage API records the actual review month in its generated issue.
  // Do not substitute the creation month for a shortage reported late.
  if (isSupply(ticket)) {
    const match = /^Monthly cleaning supplies not received for ([A-Za-z]+) (\d{4})\.$/.exec(ticket.issue || '');
    const month = match && MONTHS.indexOf(match[1]);
    return month !== null && month >= 0 && match
      ? match[2] + '-' + String(month + 1).padStart(2, '0') : '';
  }
  const date = new Date(ticket.created_at);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = Object.fromEntries(istMonth.formatToParts(date).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month;
}
function monthLabel(key) {
  if (!key) return '—';
  const [year, month] = key.split('-');
  return MONTHS[Number(month) - 1] + ' ' + year;
}
function formattedTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? istTime.format(date) + ' IST' : '—';
}

function useReadOnlyData(load, revision) {
  const [state, setState] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then((data) => {
      if (!controller.signal.aborted) setState({ revision, data });
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setState({ revision, error: error.response?.data?.message || 'Could not load Gurukulam tickets.' });
      }
    });
    return () => controller.abort();
  }, [load, revision]);
  return state?.revision === revision ? state : null;
}

async function getPilotQueue(signal) {
  const results = new Map();
  // Fetch the authorised pilot queue page by page so the four filters cover more
  // than the first API page without expanding the data scope.
  for (let offset = 0; !signal.aborted; offset += PAGE_SIZE) {
    const { data } = await authenticatedApiRequest({ url: API + '/tickets?offset=' + offset, signal });
    if (!Array.isArray(data?.tickets)) throw new Error('Invalid queue response.');
    const previousSize = results.size;
    for (const ticket of data.tickets) if (ticket.id) results.set(ticket.id, ticket);
    if (!data.has_more) break;
    if (results.size === previousSize) throw new Error('Ticket pagination did not advance.');
  }
  return [...results.values()];
}

function Status({ ticket }) {
  const status = statusOf(ticket);
  return <span className={'gk-badge gk-status-' + status}>{statuses[status] || 'Unknown'}</span>;
}

function Loading({ label = 'Loading tickets…' }) {
  return <section className="gk-card gk-loading" aria-busy="true" role="status" aria-label={label}>
    <span className="sr-only">{label}</span><i /><i /><i />
  </section>;
}
function Failure({ error, onRetry }) {
  return <div className="gk-error" role="alert"><span><CircleAlert size={20} aria-hidden="true" />{error}</span>
    <button type="button" className="gk-button" onClick={onRetry}>Retry</button>
  </div>;
}

function Filter({ label, value, onChange, choices }) {
  return <select className="gk-select" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
    {choices.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
  </select>;
}

function TicketQueue() {
  const [mode, setMode] = useState('supplies');
  const [filters, setFilters] = useState(defaultFilters);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(0);
  const state = useReadOnlyData(getPilotQueue, revision);
  const source = state?.data || [];
  const scope = mode === 'supplies' ? source.filter(isSupply) : source;
  const months = [...new Set(scope.map(monthKey).filter(Boolean))].sort().reverse();
  const schools = [...new Map(scope.map((t) => [t.school_code, t.school])).entries()].sort((a,b) => a[1].localeCompare(b[1]));
  const staff = [...new Set(scope.map(officer).filter((n) => n !== '—' && n !== 'Unassigned'))].sort();
  const filtered = scope.filter((t) =>
    (!filters.month || monthKey(t) === filters.month)
    && (!filters.school || t.school_code === filters.school)
    && (!filters.assignee || officer(t) === filters.assignee)
    && (!filters.status || statusOf(t) === filters.status));
  const changingFilter = (key) => (value) => { setFilters((current) => ({ ...current, [key]: value })); setPage(0); };
  const changeQueue = (value) => { setMode(value); setFilters(defaultFilters); setPage(0); };
  const refresh = () => { setPage(0); setRevision((n) => n + 1); };
  const filteredView = Object.values(filters).some(Boolean);
  const link = (t) => gurukulamQueuePath + '/tickets/' + encodeURIComponent(t.id);
  return <div className="gk-page gk-queue">
    <header className="gk-heading">
      <div><h1>Gurukulam Ticketing System</h1><p>Read-only monitoring queue across authorised schools.</p></div>
      <button className="gk-button" type="button" onClick={refresh}><RefreshCw size={15} aria-hidden="true" />Refresh</button>
    </header>
    <section className="gk-card gk-filters" aria-label="Ticket filters">
      <div className="gk-chips"><span>Queue Filter:</span>
        {[['all','All Tickets'],['supplies','Cleaning Supplies Shortage']].map(([value, name]) =>
          <button className="gk-chip" type="button" key={value} aria-pressed={mode === value} onClick={() => changeQueue(value)}>{name}</button>)}
      </div>
      <div className="gk-filter-grid">
        <Filter label="Filter by Month" value={filters.month} onChange={changingFilter('month')}
          choices={[['','Month: All Months'], ...months.map((m) => [m, monthLabel(m)])]} />
        <Filter label="Filter by School" value={filters.school} onChange={changingFilter('school')}
          choices={[['','School: All Schools'], ...schools]} />
        <Filter label="Filter by FO" value={filters.assignee} onChange={changingFilter('assignee')}
          choices={[['','FO: All FOs'], ...staff.map((name) => [name, name]), ['Unassigned','Unassigned']]} />
        <Filter label="Filter by Status" value={filters.status} onChange={changingFilter('status')}
          choices={[['','Status: All'], ...Object.entries(statuses)]} />
      </div>
    </section>
    {!state && <Loading />}
    {state?.error && <Failure error={state.error} onRetry={refresh} />}
    {state?.data && filtered.length === 0 && <section className="gk-card gk-empty" role="status">
      {mode === 'supplies' ? <CircleCheck className="gk-empty-good" size={36} aria-hidden="true" /> : <ClipboardList size={36} aria-hidden="true" />}
      <h2>{mode === 'supplies' ? 'No cleaning supplies shortages' : 'No tickets found'}</h2>
      <p>{filteredView ? 'No tickets match the selected filters.' : mode === 'supplies'
        ? 'No shortage tickets have been reported for the authorised schools.' : 'New tickets will appear here when a school raises one.'}</p>
    </section>}
    {filtered.length > 0 && <section className="gk-card gk-table-panel" aria-label="Gurukulam ticket queue">
      <div className="gk-table-scroll">
        <table className="gk-table">
          <thead><tr>{['Ticket ID','School','Month',mode === 'supplies' ? 'Delivery Status' : 'Issue / Category',
            'Assigned FO','Status','Updated Time'].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((ticket) => <tr key={ticket.id}>
            <td><Link className="gk-ticket-id" to={link(ticket)}>{ticket.reference}</Link></td>
            <td className="gk-school-cell">{ticket.school}</td>
            <td>{monthLabel(monthKey(ticket))}</td>
            <td className="gk-issue-cell">{mode === 'supplies' ? 'Not Received reported'
              : <><strong>{ticket.area}</strong><span title={ticket.issue}>{ticket.issue}</span></>}</td>
            <td className={ticket.unassigned_reason ? 'gk-officer-unassigned' : ''}>{officer(ticket)}
              {ticket.unassigned_reason && <small>{routingLabels[ticket.unassigned_reason] || 'Assignment unavailable'}</small>}</td>
            <td><Status ticket={ticket} /></td>
            <td className="gk-time">{formattedTime(updates(ticket))}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {filtered.length > PAGE_SIZE && <nav className="gk-pagination" aria-label="Ticket pages">
        <button className="gk-button" disabled={!page} onClick={() => setPage((n) => n - 1)}>Previous</button>
        <span>Page {page + 1} of {Math.ceil(filtered.length / PAGE_SIZE)}</span>
        <button className="gk-button" disabled={(page + 1) * PAGE_SIZE >= filtered.length} onClick={() => setPage((n) => n + 1)}>Next</button>
      </nav>}
    </section>}
  </div>;
}

function Evidence({ ticketId, kind }) {
  const [state, setState] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    let url;
    authenticatedApiRequest({ url: evidenceUrl(ticketId, kind), responseType: 'blob', signal: control.signal })
      .then(({ data }) => {
        if (control.signal.aborted) return;
        url = URL.createObjectURL(data);
        setState({ url, revision });
      })
      .catch(() => { if (!control.signal.aborted) setState({ error: true, revision }); });
    return () => { control.abort(); if (url) URL.revokeObjectURL(url); };
  }, [ticketId, kind, revision]);
  const current = state?.revision === revision ? state : null;
  const label = kind === 'before' ? 'Reported photo' : 'Completion photo';
  return <figure className="gk-evidence">
    <figcaption><Paperclip size={16} aria-hidden="true" />{label}</figcaption>
    {!current && <p role="status">Loading photo…</p>}
    {current?.error && <button type="button" className="gk-button" onClick={() => setRevision((n) => n + 1)}>Retry photo</button>}
    {current?.url && <a href={current.url} target="_blank" rel="noreferrer" aria-label={'Open ' + label.toLowerCase()}><img src={current.url} alt={label} /></a>}
  </figure>;
}

function DetailContent({ ticket }) {
  const [pdfState, setPdfState] = useState('');
  const pdfDialog = useRef(null);
  const supply = isSupply(ticket);
  const kinds = evidenceKinds(ticket);
  const fields = [
    ['School', ticket.school], ['District', ticket.district], ['Area', ticket.area],
    ...(supply ? [['Review month', monthLabel(monthKey(ticket))], ['Reported delivery status', 'Not Received']] : []),
    ['Assigned FO', officer(ticket)], ['Status', statuses[statusOf(ticket)]],
  ].filter(([,value]) => value);
  const events = [
    [supply ? 'Monthly check submitted' : 'Ticket raised', ticket.created_at],
    ['Field Officer started work', ticket.accepted_at],
    ['Field Officer closed the ticket', ticket.closed_at],
    ['Requester cancelled the ticket', ticket.cancelled_at],
  ].filter(([,time]) => time);
  const download = async () => {
    if (pdfState === 'busy') return;
    setPdfState('busy');
    try {
      const photos = await Promise.all(kinds.map(async (kind) => {
        const { data } = await authenticatedApiRequest({ url: evidenceUrl(ticket.id, kind), responseType: 'blob' });
        return { label: kind === 'before' ? 'Reported photo' : 'Completion photo', blob: data };
      }));
      await downloadGurukulamTicketPdf(ticket.reference,
        [...fields, ['Issue', ticket.issue], ...events.map(([label,time]) => [label, formattedTime(time)]),
          ...(ticket.resolution ? [['Resolution', ticket.resolution]] : [])], photos);
      setPdfState('done');
      pdfDialog.current?.showModal();
    } catch { setPdfState('error'); }
  };
  return <>
    <header className="gk-heading">
      <div><div className="gk-detail-title"><h1>{ticket.reference}</h1>
        <span className="gk-badge gk-status-accepted">{supply ? 'Cleaning Supplies Shortage' : ticket.area}</span><Status ticket={ticket} />
      </div><p>{[ticket.school, supply ? monthLabel(monthKey(ticket)) : ticket.district, 'Assigned FO: ' + officer(ticket)].filter(Boolean).join(' · ')}</p></div>
      <div className="gk-detail-actions"><span className="gk-read-only"><Eye size={18} aria-hidden="true" />Read-only Help Desk</span>
        <button type="button" className="gk-button gk-primary" onClick={download} disabled={pdfState === 'busy'}>
          <FileDown size={18} aria-hidden="true" />{pdfState === 'busy' ? 'Preparing PDF…' : 'Download PDF'}
        </button>
      </div>
    </header>
    {pdfState === 'error' && <Failure error="The PDF could not be prepared. Check your connection and try again." onRetry={download} />}
    <dialog className="gk-card gk-pdf-dialog" ref={pdfDialog} aria-labelledby="gk-pdf-title">
      <h2 id="gk-pdf-title">PDF Report Ready · {ticket.reference}</h2>
      <p>{pdfState === 'done' ? 'The PDF was downloaded with the ticket details and any authorised photos.' : ''}</p>
      <form method="dialog"><button className="gk-button gk-primary" type="submit">Done</button></form>
    </dialog>
    <div className="gk-detail-grid">
      <div className="gk-card-column">
        <section className="gk-card gk-detail-card"><h2>{supply ? 'Monthly Supplies Review' : 'Ticket Details'}</h2>
          <div className="gk-inset"><dl className="gk-facts">{fields.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></div>
          {ticket.issue && <p className="gk-issue-text">{ticket.issue}</p>}
        </section>
        <section className="gk-card gk-detail-card"><h2>Authorised Attachments</h2>
          {kinds.length ? kinds.map((kind) => <Evidence key={kind} ticketId={ticket.id} kind={kind} />)
            : <p className="gk-inset">No attachments are available for this ticket.</p>}
        </section>
      </div>
      <div className="gk-card-column">
        <section className="gk-card gk-detail-card"><h2>{supply ? 'Delivery History' : 'Ticket History'}</h2>
          <ol className="gk-history">{events.map(([label,time]) => <li key={label}><strong>{label}</strong><span>{formattedTime(time)}</span></li>)}</ol>
        </section>
        <section className="gk-card gk-detail-card"><h2>Closure Details</h2>
          <div className="gk-inset gk-closure">
            <strong>{ticket.cancelled_at ? 'Cancelled by requester' : ticket.closed_at ? 'Closed by Field Officer' : 'Pending Field Officer verification'}</strong>
            {ticket.closed_at && <p>{formattedTime(ticket.closed_at)}</p>}
            {!ticket.closed_at && !ticket.cancelled_at && <p>Only the assigned Field Officer can verify and close this ticket.</p>}
            {ticket.resolution && <p className="gk-issue-text">{ticket.resolution}</p>}
          </div>
        </section>
      </div>
    </div>
  </>;
}

function TicketDetail({ ticketId }) {
  const [revision, setRevision] = useState(0);
  const [load] = useState(() => async (signal) => {
    const { data } = await authenticatedApiRequest({ url: API + '/tickets/' + encodeURIComponent(ticketId), signal });
    return data?.ticket;
  });
  const state = useReadOnlyData(load, revision);
  return <div className="gk-page gk-detail">
    <Link className="gk-back" to={gurukulamQueuePath}><ArrowLeft size={16} aria-hidden="true" />Back to queue</Link>
    {!state && <Loading label="Loading ticket…" />}
    {state && !state.data && <Failure error={state.error || 'Ticket not found.'} onRetry={() => setRevision((n) => n + 1)} />}
    {state?.data && <DetailContent ticket={state.data} />}
  </div>;
}

export default function GurukulamTicketingPage() {
  const { ticketId } = useParams();
  const { pathname, search } = useLocation();
  const { user } = useAuth();
  const access = useGurukulamHeadOfficeGate();
  if (access.pending) return <p role="status">Checking Gurukulam access…</p>;
  if (!access.allowed) return <p role="alert">AP Gurukulam ticketing is unavailable for this account.</p>;
  return <div className="gk-surface" key={user.id}>
    {ticketId ? <TicketDetail key={ticketId} ticketId={ticketId} /> :
      isGurukulamChecklistView(pathname, search, user) ? <GurukulamVisitChecklist previewOnly={isGurukulamChecklistMeetingDemo(user) && (!gurukulamChecklistEnabled || new URLSearchParams(search).get('demo') === '1' || new URLSearchParams(search).get('school') === 'MAPLE-GROVE-DEMO')} /> : <TicketQueue />}
  </div>;
}
