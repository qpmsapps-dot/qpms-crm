import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../context/auth-context.js';
import { authenticatedApiRequest } from '../../services/api.js';
import { isPlatformAdmin } from '../../utils/authRoles.js';

export const gurukulamQueuePath = '/hospital-ticketing/gurukulam';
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
const panel = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950';
const button = 'rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50 dark:border-slate-700';

function useGurukulamHeadOfficeGate() {
  const { user } = useAuth();
  const id = gurukulamEnabled && (isGurukulamHeadOffice(user) || isPlatformAdmin(user))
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

function age(ticket) {
  const minutes = Math.max(0, Math.floor((Date.parse(ticket.closed_at || new Date().toISOString()) - Date.parse(ticket.created_at)) / 60000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`;
}

function useTicketData(url, revision) {
  const [state, setState] = useState(null);
  useEffect(() => {
    const control = new AbortController();
    authenticatedApiRequest({ url, signal: control.signal })
      .then(({ data }) => {
        if (!control.signal.aborted) setState({ url, revision, data });
      })
      .catch((error) => {
        if (!control.signal.aborted) {
          setState({
            url, revision,
            error: error.response?.data?.message || 'Unable to load AP Gurukulam tickets.',
          });
        }
      });
    return () => control.abort();
  }, [url, revision]);
  return state?.url === url && state?.revision === revision ? state : null;
}

function Assignment({ ticket }) {
  if (!ticket.unassigned_reason) return ticket.assignee || '—';
  return (
    <div>
      <span className="rounded bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-900">Unassigned</span>
      <p className="mt-1 text-xs text-slate-500">{routingLabels[ticket.unassigned_reason]}</p>
    </div>
  );
}

function TicketQueue() {
  const [queue, setQueue] = useState('all');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const state = useTicketData(`${API}/tickets?queue=${queue}&offset=${offset}`, revision);
  const tickets = state?.data?.tickets;
  return (
    <section className={panel} aria-label="Gurukulam ticket queue">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {['all', 'unassigned'].map((value) => (
          <button key={value} type="button" aria-pressed={queue === value}
            className={`${button} ${queue === value ? 'bg-qpms-600 text-white' : ''}`}
            onClick={() => { setQueue(value); setOffset(0); }}>
            {value === 'all' ? 'All tickets' : 'Unassigned'}
          </button>
        ))}
        <button type="button" className={`${button} ml-auto`} onClick={() => setRevision(revision + 1)}>Refresh</button>
      </div>
      {!state && <p role="status">Loading tickets…</p>}
      {state?.error && <p role="alert" className="text-red-700 dark:text-red-400">{state.error}</p>}
      {tickets?.length === 0 && <p role="status">{queue === 'unassigned' ? 'No unassigned tickets.' : 'No tickets yet.'}</p>}
      {tickets?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                {['Ticket', 'Status', 'School', 'Area', 'Assignee', 'Age', 'Evidence'].map((label) => (
                  <th key={label} scope="col" className="px-3 py-3">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {tickets.map((ticket) => (
                <tr key={ticket.id}>
                  <td className="px-3 py-3">
                    <Link className="font-bold text-qpms-600 underline dark:text-blue-300" to={`${gurukulamQueuePath}/tickets/${ticket.id}`}>{ticket.reference}</Link>
                    <p className="max-w-60 truncate text-slate-500" title={ticket.issue}>{ticket.issue}</p>
                  </td>
                  <td className="px-3 py-3 font-semibold capitalize">{ticket.cancelled_at ? 'Cancelled by requester' : ticket.status}</td>
                  <td className="px-3 py-3">{ticket.school}<p className="text-xs text-slate-500">{ticket.school_code}</p></td>
                  <td className="px-3 py-3">{ticket.area}</td>
                  <td className="px-3 py-3"><Assignment ticket={ticket} /></td>
                  <td className="px-3 py-3">{age(ticket)}</td>
                  <td className="px-3 py-3">{[ticket.has_before && 'Before', ticket.has_after && 'After'].filter(Boolean).join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(offset > 0 || state?.data?.has_more) && (
        <div className="mt-4 flex gap-2">
          <button type="button" className={button} disabled={!offset} onClick={() => setOffset(offset - PAGE_SIZE)}>Previous</button>
          <button type="button" className={button} disabled={!state?.data?.has_more} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</button>
        </div>
      )}
    </section>
  );
}

function Evidence({ ticketId, kind }) {
  const [state, setState] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    let objectUrl;
    authenticatedApiRequest({
      url: `${API}/tickets/${encodeURIComponent(ticketId)}/evidence/${kind}`,
      responseType: 'blob',
      signal: control.signal,
    }).then(({ data }) => {
      if (control.signal.aborted) return;
      objectUrl = URL.createObjectURL(data);
      setState({ objectUrl, revision });
    }).catch(() => {
      if (!control.signal.aborted) setState({ revision, error: true });
    });
    return () => {
      control.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [ticketId, kind, revision]);
  const current = state?.revision === revision ? state : null;
  return (
    <figure>
      <figcaption className="mb-2 font-semibold capitalize">{kind} photo</figcaption>
      {!current && <p role="status">Loading photo…</p>}
      {current?.error && <button type="button" className={button} onClick={() => setRevision(revision + 1)}>Retry photo</button>}
      {current?.objectUrl && <img className="max-h-80 max-w-full rounded-lg object-contain" src={current.objectUrl} alt={`${kind} evidence`} />}
    </figure>
  );
}

function TicketDetail({ ticketId }) {
  const [revision, setRevision] = useState(0);
  const state = useTicketData(`${API}/tickets/${encodeURIComponent(ticketId)}`, revision);
  const ticket = state?.data?.ticket;
  return (
    <section className={`${panel} space-y-5`}>
      <Link className="text-sm font-semibold text-qpms-600 underline dark:text-blue-300" to={gurukulamQueuePath}>Back to queue</Link>
      {!state && <p role="status">Loading ticket…</p>}
      {state?.error && (
        <div className="space-y-2">
          <p role="alert">{state.error}</p>
          <button className={button} type="button" onClick={() => setRevision(revision + 1)}>Retry</button>
        </div>
      )}
      {ticket && (
        <>
          <h2 className="text-xl font-bold">{ticket.reference}</h2>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[
              ['School', `${ticket.school} (${ticket.school_code})`],
              ['District', ticket.district], ['Zone', ticket.zone], ['Area', ticket.area],
              ['Status', ticket.cancelled_at ? 'Cancelled by requester' : <span className="capitalize">{ticket.status}</span>],
              ...(ticket.cancelled_at ? [['Cancelled at', new Date(ticket.cancelled_at).toLocaleString()]] : []),
              ['Assignee', <Assignment ticket={ticket} />],
              ['Age', age(ticket)], ['Raised', new Date(ticket.created_at).toLocaleString()],
              ['Closed', ticket.closed_at && new Date(ticket.closed_at).toLocaleString()],
            ].filter(([, value]) => value).map(([label, value]) => (
              <div key={label}><dt className="text-xs font-semibold text-slate-500">{label}</dt><dd>{value}</dd></div>
            ))}
          </dl>
          <div><h3 className="font-bold">Issue</h3><p className="whitespace-pre-wrap break-words">{ticket.issue}</p></div>
          {ticket.resolution && <div><h3 className="font-bold">Resolution</h3><p className="whitespace-pre-wrap break-words">{ticket.resolution}</p></div>}
          <div className="grid gap-4 sm:grid-cols-2">
            {ticket.has_before && <Evidence ticketId={ticketId} kind="before" />}
            {ticket.has_after && <Evidence ticketId={ticketId} kind="after" />}
          </div>
        </>
      )}
    </section>
  );
}

export default function GurukulamTicketingPage() {
  const { ticketId } = useParams();
  const { user } = useAuth();
  const access = useGurukulamHeadOfficeGate();
  if (access.pending) return <p role="status">Checking Gurukulam access…</p>;
  if (!access.allowed) {
    return <p role="alert">AP Gurukulam ticketing is unavailable for this account.</p>;
  }
  return (
    <div className="space-y-5" key={user.id}>
      <header>
        <h1 className="text-2xl font-bold">AP Gurukulam</h1>
        <p className="text-sm text-slate-500">Head Office ticket monitoring</p>
      </header>
      {ticketId ? <TicketDetail key={ticketId} ticketId={ticketId} /> : <TicketQueue />}
    </div>
  );
}
