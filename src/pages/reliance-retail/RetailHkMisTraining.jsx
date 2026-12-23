import RetailLoadingOverlay from '../../components/reliance-retail/RetailLoadingOverlay.jsx';
import { useLocation } from 'react-router-dom';
import { readRetailNavigation } from '../../utils/retailNavigation.js';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { RefreshCw, GraduationCap, Filter, Search, Table2, CheckCircle2, TriangleAlert, Minus } from 'lucide-react';
import { reportingState, indiaToday } from '../../../backend/shared/retailAttendance.js';
import { usePageTitle } from '../../hooks/usePageTitle.js';
import { authenticatedApiRequest } from '../../services/api.js';
import { ReportNotice, ReportPager } from '../../components/reliance-retail/RetailReportUi.jsx';
import { reportPage } from '../../utils/retailReportView.js';
import TrainingV2Overview from '../../components/reliance-retail/TrainingV2Overview.jsx';
import TrainingV2Drawer from '../../components/reliance-retail/TrainingV2Drawer.jsx';
import TrainingExportControls from '../../components/reliance-retail/TrainingExportControls.jsx';
import { authorizeHkTrainingEvidence, loadHkMisTraining, fetchHkTrainingDetail, filterHkTrainingRows } from '../../utils/retailHkMisTraining.js';
import { trainingOverview, trainingEvidenceState } from '../../utils/trainingView.js';
import '../../components/reliance-retail/deepCleaningV2.css';
import '../../components/reliance-retail/trainingV2.css';
import '../../components/reliance-retail/mepcTrainingUploads.css';
export default function RetailHkMisTraining({mepc=false,extra=null,central=false}) {
  usePageTitle(mepc?'Reliance Retail MEPC Training':'Reliance Retail HK Training');
  const location = useLocation();
  const [entryScope] = useState(() => readRetailNavigation(location.state, 'training', indiaToday()));
  const [hkReport, setHkReport] = useState(null);
  const [sessions, setSessions] = useState([]),
    [snapshot, setSnapshot] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(true),
    [detail, setDetail] = useState(null),
    [evidenceLinks, setEvidenceLinks] = useState({});
  const [from, setFrom] = useState(entryScope?.from || indiaToday().slice(0, 7) + '-01'),
    [to, setTo] = useState(entryScope?.to || indiaToday()),
    [filter, setFilter] = useState(() => entryScope ? { state: entryScope.hkGeographicState || entryScope.state, store: entryScope.store } : {}),
    [query, setQuery] = useState('');
  const [page, setPage] = useState(0),
    [size, setSize] = useState(25),
    [refresh, setRefresh] = useState(0),
    [detailBusy, setDetailBusy] = useState(false),
    [detailError, setDetailError] = useState('');
  const [selected, setSelected] = useState(null),
    [linkErrors, setLinkErrors] = useState({});
  const inspection = useRef(0);
  const invalidateInspection = useCallback(() => {
    inspection.current++;
  }, []);
  const closeDetail = useCallback(() => {
    inspection.current++;
    setSelected(null);
    setDetail(null);
    setDetailError('');
    setEvidenceLinks({});
    setLinkErrors({});
    setDetailBusy(false);
  }, []);
  function resetView() {
    setPage(0);
    closeDetail();
  }
  useEffect(() => {
    let live = true;
    invalidateInspection();
    queueMicrotask(() => {
      if (live) {
        setBusy(true);
        setError('');
        setSessions([]);
        setHkReport(null);
        setSnapshot(null);
        setSelected(null);
        setDetail(null);
        setDetailError('');
        setEvidenceLinks({});
        setLinkErrors({});
        setDetailBusy(false);
      }
    });
    loadHkMisTraining(authenticatedApiRequest,{from,to},mepc).then(report=>{
      if(live){setHkReport(report);setSessions(report.rows);setSnapshot(report.snapshot);}
    }).catch(cause=>{
      if(live)setError(cause.response?.data?.message||cause.message);
    }).finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;invalidateInspection();};
  }, [from, to, refresh, invalidateInspection,mepc]);
  const rows = useMemo(() => filterHkTrainingRows(sessions,filter,query),[sessions,filter,query]);
  const change = (key, value) => {
    resetView();
    setFilter(previous => ({
      ...previous,
      ...(key==='state'?{store:''}:{}),
      [key]: value
    }));
  };
  async function inspect(id, row) {
    const request = ++inspection.current;
    setSelected(row || rows.find(r => r.id === id));
    setDetailError('');
    setDetail(null);
    setEvidenceLinks({});
    setLinkErrors({});
    setDetailBusy(true);
    try {
      const data=await fetchHkTrainingDetail(authenticatedApiRequest,hkReport,id);
      if (request === inspection.current) setDetail(data);
    } catch (e) {
      if (request === inspection.current) setDetailError(e.response?.data?.message || e.message);
    } finally {
      if (request === inspection.current) setDetailBusy(false);
    }
  }
  async function viewEvidence(evidence) {
    const request = inspection.current;
    try {
      setLinkErrors(previous => ({
        ...previous,
        [evidence.id]: ''
      }));
      const url=await authorizeHkTrainingEvidence(authenticatedApiRequest,detail.session.id,evidence.id,mepc);
      if (!url || !url.startsWith('https://')) throw Error('Evidence link unavailable.');
      if (request === inspection.current) setEvidenceLinks(previous => ({
        ...previous,
        [evidence.id]: url
      }));
      return request === inspection.current ? url : null;
    } catch (e) {
      if (request === inspection.current) {
        setEvidenceLinks(previous => {
          const next = {
            ...previous
          };
          delete next[evidence.id];
          return next;
        });
        setLinkErrors(previous => ({
          ...previous,
          [evidence.id]: e.response?.data?.message || e.message
        }));
      }
    }
  }
  const select = (label, key, options) => <label key={key}>{label}<select aria-label={`Training ${label}`} value={filter[key] || ''} onChange={e => change(key, e.target.value)}><option value="">All</option>{options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>;
  const overview = useMemo(() => {
      const data=trainingOverview(rows);
      const allowed=new Set((snapshot?.stores||[]).map(store=>reportingState(store.state)));
      data.summary.rows=data.summary.rows.filter(row=>allowed.has(row.state));
      return data;
    }, [rows,snapshot]),
    available = !busy && !error;
  const today = indiaToday(),
    active = Object.values(filter).filter(Boolean).length + Number(Boolean(query.trim())) + Number(from !== today.slice(0, 7) + '-01' || to !== today);
  function resetFilters() {
    resetView();
    setFilter({});
    setQuery('');
    setFrom(today.slice(0, 7) + '-01');
    setTo(today);
  }
  return <section className={'retail-report dc-v2 tv-v2 dc-layout' + (selected ? ' dc-with-drawer' : '')}><div className="dc-main"><header className="dc-page-header"><div><p className="dc-eyebrow">RELIANCE RETAIL / OPERATIONS</p><div className="dc-title"><GraduationCap size={38} /><div><h1>{mepc?'MEPC Training':'HK Training'}</h1><p>Monitor training sessions, attendance, topics and evidence across stores.</p></div></div></div><div className="dc-actions">{(mepc||central)&&<button type="button" className="mepc-primary" onClick={()=>document.getElementById("mepc-mis-training-uploads")?.scrollIntoView({behavior:"smooth",block:"start"})}>Upload Training Photos</button>}<button disabled={busy} onClick={() => {
            resetView();
            setRefresh(v => v + 1);
          }}><RefreshCw size={14} />Refresh</button><TrainingExportControls rows={rows} hkReport={hkReport} snapshot={snapshot} filter={filter} query={query} from={from} to={to} disabled={busy || !!error || !hkReport}/></div></header>
 <TrainingV2Overview data={overview} available={available} hkOnly={!mepc} mepcOnly={mepc} />
 <section className="dc-card dc-filter-card"><div className="dc-card-heading"><h2><Filter size={17} />Filters <span className="dc-filter-count">{active} Active</span></h2><button onClick={resetFilters}><RefreshCw size={12} />Reset</button></div><div className="tv-filters"><label>From<input aria-label="Training from" type="date" value={from} max={to} onChange={e => {
              if (e.target.value) {
                resetView();
                setFrom(e.target.value);
              }
            }} /></label><label>To<input aria-label="Training to" type="date" value={to} min={from} onChange={e => {
              if (e.target.value) {
                resetView();
                setTo(e.target.value);
              }
            }} /></label>{select('State', 'state', [...new Set((snapshot?.stores||[]).map(store=>store.state))].sort().map(state=>[state,state]))}{select('Store', 'store', (snapshot?.stores || []).filter(item=>!filter.state||item.state===filter.state).map(item => [item.id, item.store_code + ' / ' + item.store_name]))}<label>Search<span className="dc-search"><Search size={13} /><input aria-label="Search Training records" type="search" value={query} placeholder="Store code, name or trainer" onChange={e => {
                resetView();
                setQuery(e.target.value);
              }} /></span></label></div></section>
 {busy && <RetailLoadingOverlay label="Loading Training records…" />}{error && <ReportNotice error>{error}<button disabled={busy} onClick={() => {
          resetView();
          setRefresh(v => v + 1);
        }}>Retry Training records</button></ReportNotice>}
 <section className="dc-card dc-work"><div className="dc-card-heading"><h2><Table2 size={17} />Training records</h2><span>{rows.length} records</span><button disabled={!rows.length} onClick={() => {
            setSize(100);
            setPage(0);
          }}>Show 100</button></div><div className="dc-table-scroll" role="region" aria-label="Completed training records" tabIndex={0}><table><thead><tr>{['Date', 'Class', 'Store Code', 'Store Name', 'State', 'Trainer', 'Topics', 'Attendees', 'Evidence', 'Actions'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead><tbody>{reportPage(rows, page, size).map(row => {
                const ev = trainingEvidenceState(row);
                return <tr key={row.id} className={selected?.id === row.id ? 'dc-selected' : ''}><td>{row.training_date}</td><td><span className={'tv-class tv-' + row.training_class}>{row.training_class}</span></td><td><strong>{row.store?.store_code || 'Not recorded'}</strong></td><td>{row.store?.store_name || 'Not recorded'}</td><td>{row.store?.state || row.state || 'Not recorded'}</td><td>{row.trainer_name || 'Not recorded'}</td><td>{row.topic_count == null ? row.topics_text || 'Unknown' : row.topic_count + ' Topics'}</td><td>{row.attendee_count ?? 'Not recorded'}</td><td><span className={'tv-evidence tv-' + ev.replaceAll(' ', '-')} title={ev}>{ev === 'Available' ? <CheckCircle2 size={15} /> : ev === 'Missing required' ? <TriangleAlert size={15} /> : <Minus size={15} />}<span className="tv-sr">{ev}</span></span></td><td>{<TrainingExportControls row={row} hkReport={hkReport} disabled={busy||!hkReport} snapshot={snapshot}><button aria-label={'View Training evidence for ' + (row.store?.store_code || row.id)} onClick={() => void inspect(row.id, row)}>View</button></TrainingExportControls>}</td></tr>;
              })}</tbody></table></div>{available && !rows.length && <p className="dc-empty">No authorized Training records match these filters.</p>}<ReportPager label="Training records" count={rows.length} page={page} size={size} onPage={setPage} onSize={setSize} /></section>
 <p className="tv-record-extra">{mepc?"MEPC MIS: FO-submitted MEPC records and verified evidence only. MIS-uploaded records are listed separately below.":"HK MIS: authorized HK records and verified evidence only. Attendee details, original evidence filenames, audit trail, and historical ownership are not available in this report."}</p>{extra}</div>
 {selected && <TrainingV2Drawer key={selected.id} record={selected} detail={detail} busy={detailBusy} error={detailError} links={evidenceLinks} linkErrors={linkErrors} onAuthorize={viewEvidence} onRetry={() => void inspect(selected.id, selected)} onClose={closeDetail} />}</section>;
}
