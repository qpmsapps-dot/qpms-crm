import {clientMaintenanceTaskTotals,readReportedMaintenance,readStoreMatchedPM,selectMaintenanceBasis,formatReportedMaintenance} from '../../utils/retailReportedMaintenanceView.js';
import {isCooRetailViewer} from '../../../backend/shared/retailCooViewer.js';
import RetailLoadingOverlay from '../../components/reliance-retail/RetailLoadingOverlay.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ScanLine, Wrench, Sparkles, GraduationCap, Download, RefreshCw, Expand } from 'lucide-react';
import { useAuth } from '../../context/auth-context.js';
import { canAccessRoute } from '../../utils/authRoles.js';
import { authenticatedApiRequest } from '../../services/api.js';
import { usePageTitle } from '../../hooks/usePageTitle.js';
import { indiaToday, reportingState } from '../../../backend/shared/retailAttendance.js';
import { reportingPeriod } from './ifmsDashboardModel.js';
import { EXECUTIVE_MODULES, EXECUTIVE_STATES, stateName, number, executiveReport, isNovemberCleaningTargetSummary, showDecemberCmConfirmations, withDecemberCmCompleted } from '../../utils/retailExecutiveReport.js';
import { MetricFacts, ModuleLink, ReportBoundary } from '../../components/reliance-retail/ExecutiveReportUi.jsx';
import { StateBars } from '../../components/reliance-retail/ExecutiveCharts.jsx';
import { loadHkDashboard } from '../../utils/retailHkDashboard.js';
import ExecutiveAttendanceTrend from '../../components/reliance-retail/ExecutiveAttendanceTrend.jsx';
import './retailExecutive.css';
import './retailCompact.css';

const storageKey = 'qpms-retail-executive-v3';
const formatTime = v => v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST' : 'Unavailable';
function savedScope(key) {
  try { const v = JSON.parse(sessionStorage.getItem(key)); return /^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(v?.month) ? v : {}; } catch { return {}; }
}
export default function RetailDashboard({ hkMis = false, centralMis=false } = {}) {
  usePageTitle('Reliance Retail Operations Dashboard');
  const { user } = useAuth(), today = indiaToday();
  const cooView = isCooRetailViewer(user);
  const preferenceKey = cooView ? storageKey + ':coo:' + user.profileId : centralMis ? storageKey + ":central:" + (user?.profileId||user?.id||"") : hkMis ? storageKey + ':hk:' + (user?.profileId || user?.id || '') : storageKey;
  const [initial] = useState(() => hkMis ? {} : savedScope(preferenceKey));
  const [month, setMonth] = useState(initial.month || today.slice(0, 7)), [state, setState] = useState(EXECUTIVE_STATES.includes(initial.state) ? initial.state : ''), [store, setStore] = useState(initial.store || '');
  const [cutoff, setCutoff] = useState(initial.cutoff || ''), [refresh, setRefresh] = useState(0), [loaded, setLoaded] = useState(null), [error, setError] = useState('');
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState(''), [selected, setSelected] = useState('attendance'), [attendanceClass, setAttendanceClass] = useState(hkMis ? 'hk' : 'overall'), [executive, setExecutive] = useState(false);
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const root = useRef(null), scroll = useRef(initial.scroll || 0), restored = useRef(false);
  const period = reportingPeriod(month, today);
  const to = cutoff && cutoff >= period.start && cutoff <= period.end ? cutoff : period.end;
  const requestKey = month + ':' + to;
  const data = loaded?.key === requestKey ? loaded.current : null;
  const busy = loaded?.key !== requestKey && !error;
  const scope = useMemo(() => ({ month, from: period.start, to, state, store, ...(hkMis ? { hkMis: true } : {}) }), [month, period.start, to, state, store, hkMis]);
  const [cmConfirmation, setCmConfirmation] = useState(null);
  const showCmConfirmation = !hkMis && showDecemberCmConfirmations(period.start, to);
  const cmConfirmationKey = requestKey + ':' + refresh;
  const canOpen = useCallback(route => canAccessRoute(user, route), [user]);
  const canReadCmConfirmation = canOpen('/reliance-retail/cmpm');
  const currentConfirmation = cmConfirmation?.key === cmConfirmationKey && cmConfirmation?.user === user ? cmConfirmation : null;
  const cmConfirmationData = canReadCmConfirmation ? currentConfirmation?.module : null;
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const listener = () => setReduced(media.matches); media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    queueMicrotask(() => { if (live) { setError(''); setLoaded(null); } });
    if (!to) { queueMicrotask(() => { if (live) setError('Upcoming reporting period.'); }); return () => { live = false; controller.abort(); }; }
    const request = params => Promise.resolve().then(() => {
      if(!live)throw new DOMException('Cancelled report request','AbortError');
      return authenticatedApiRequest({ url: centralMis?'/api/reliance-retail/mis/central-standard/dashboard':'/api/reliance-retail/module-reports/dashboard', params, signal: controller.signal });
    }).then(r => {
      const report = centralMis?r.data?.result:r.data?.report;
      if (!Array.isArray(report?.stores) || !report.modules || report.from !== params.from || report.to !== params.to) throw Error('Report identity or authorized Store Master inventory is incomplete.');
      return report;
    });
    const range = { from: period.start, to };
    (hkMis ? loadHkDashboard(authenticatedApiRequest, range, controller.signal) : request(range)).then(current => {
      if (live) setLoaded({ key: requestKey, current, refreshed: new Date().toISOString() });
    }).catch(e => { if (live) setError(e.response?.data?.message || e.message); });
    return () => { live = false; controller.abort(); };
  }, [requestKey, period.start, to, refresh, hkMis,centralMis]);
  useEffect(() => {
    if (!showCmConfirmation || !canOpen('/reliance-retail/cmpm')) return;
    const controller = new AbortController();
    authenticatedApiRequest({ url: centralMis?'/api/reliance-retail/mis/mepc-standard/maintenance':'/api/reliance-retail/operations/maintenance', params: { month }, signal: controller.signal })
      .then(r => {
        if (controller.signal.aborted) return;
        const result = r.data?.result, cm = result?.modules?.cm;
        const module = result?.month === month && cm?.team_confirmation_available === true && Array.isArray(cm.stores)
          ? { team_confirmation_available: true, stores: cm.stores.map(({ id, team_confirmed_as_of }) => ({ id, team_confirmed_as_of })) } : null;
        setCmConfirmation({ key: cmConfirmationKey, user, module });
      }).catch(() => {
        if (!controller.signal.aborted) setCmConfirmation({ key: cmConfirmationKey, user, module: null });
      });
    return () => controller.abort();
  }, [showCmConfirmation, cmConfirmationKey, month, canOpen, user,centralMis]);
  useEffect(() => {
    if (!data || restored.current) return;
    const target = Number.isFinite(scroll.current) ? Math.max(0, scroll.current) : 0;
    let observer, timer;
    const finish = () => { restored.current = true; observer?.disconnect(); clearTimeout(timer); };
    const restore = () => { window.scrollTo(0, target); if (document.documentElement.scrollHeight - innerHeight >= target - 2) finish(); };
    observer = new ResizeObserver(restore);
    observer.observe(root.current);
    const frame = requestAnimationFrame(restore);
    timer = setTimeout(finish, 5000);
    window.addEventListener('wheel', finish, { once: true });
    window.addEventListener('pointerdown', finish, { once: true });
    return () => { finish(); cancelAnimationFrame(frame); window.removeEventListener('wheel', finish); window.removeEventListener('pointerdown', finish); };
  }, [data]);
  useEffect(() => {
    const save = () => { if (hkMis) return; try { sessionStorage.setItem(preferenceKey, JSON.stringify({ ...scope, cutoff, scroll: scroll.current })); } catch { /* Storage may be disabled. */ } };
    const remember = () => { scroll.current = window.scrollY; save(); };
    const beforeNavigation = event => { if (event.target.closest?.('a')) remember(); };
    save(); window.addEventListener('pagehide', remember); document.addEventListener('click', beforeNavigation, true);
    return () => { save(); window.removeEventListener('pagehide', remember); document.removeEventListener('click', beforeNavigation, true); };
  }, [scope, cutoff, preferenceKey, hkMis]);
  const displayData = useMemo(() => withDecemberCmCompleted(data, cmConfirmationData), [data, cmConfirmationData]);
  const model = useMemo(() => executiveReport(displayData, scope), [displayData, scope]);
  const attendance = model.modules.attendance;
  const cm = model.modules.cm;
  const includesBulkCm = displayData?.modules?.cm?.includes_bulk_confirmation === true;
  const novemberCleaningSummary = isNovemberCleaningTargetSummary(data, scope);
  const hkModules = [
    { id: 'attendance', title: 'HK Attendance', route: '/reliance-retail/mis/attendance-hk', note: 'HK credits / applicable mandays' },
    { id: 'cleaning', title: 'Deep Cleaning', route: '/reliance-retail/mis/cleaning', note: 'Submitted reports, scheduled or independent' },
    { id: 'training', title: 'HK Training', route: '/reliance-retail/mis/training-hk', note: 'HK operational sessions' },
  ];
  const modules = hkMis ? hkModules : EXECUTIVE_MODULES;
  const [preferStoreMatch,setPreferStoreMatch]=useState(true);
  const verifiedMaintenance = !hkMis && (centralMis || canOpen('/reliance-retail/cmpm')) && !store
    ? readReportedMaintenance(data,{from:period.start,to}).filter(r => !state || r.reporting_state === state)
    : [];
  const storeMatchedPM=!hkMis&&(centralMis||canOpen('/reliance-retail/cmpm'))&&!store?readStoreMatchedPM(data,{from:period.start,to}).filter(r=>!state||r.reporting_state===state):[];
  const usingStoreMatch=preferStoreMatch&&storeMatchedPM.length>0;
  const reportedMaintenance=selectMaintenanceBasis(verifiedMaintenance,storeMatchedPM,usingStoreMatch);

  const importedCM = clientMaintenanceTaskTotals(reportedMaintenance,'CM');
  const importedPM = clientMaintenanceTaskTotals(reportedMaintenance,'PM');
  const importedMaintenance = {cm:importedCM,pm:importedPM};
  const hasImportedMaintenance = Boolean(importedCM||importedPM);
  const allowedRegions = hkMis ? EXECUTIVE_STATES.filter(s => data?.assignedStates.some(st => reportingState(st) === s)) : EXECUTIVE_STATES;
  const allStores = (data?.stores || []).filter(s => !state || reportingState(s.state) === state);
  function changeMonth(value) { if (/^[2-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(value)) { setMonth(value); setCutoff(''); setStore(''); setError(''); } }
  async function exportSummary() {
    setExporting(true); setExportError('');
    try {
      const { default: ExcelJS } = await import('exceljs'), { downloadUnified } = await import('../../utils/retailWorkbookDownload.js');
      const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('State summary');
      sheet.addRow(['Module', 'State', 'From', 'To', 'Source', 'Metric', 'Value', 'Note']);
      for (const row of model.states.filter(r => allowedRegions.includes(r.state) && (!state || r.state === state) && r.stores > 0)) for (const m of modules) {
        const value = row.modules[m.id];
        sheet.addRow([m.title, (hkMis ? regionLabel(row.state) : stateName(row.state)), data.from, m.id === 'attendance' ? data.modules.attendance?.attendance_cutoff ?? 'No uploads for the selected month' : data.to, value.managementConfirmed ? 'Management attestation' : m.id === 'cm' && includesBulkCm ? 'Recorded calls and bulk confirmations' : 'Operational', m.note, value.value, m.id === 'attendance' ? `Selected reporting date: ${data.to}. ${value.reason || ''}` : value.reason || (m.id === 'training' ? 'Training has no target denominator.' : '')]);
        for (const [key, count] of Object.entries(value.counts)) sheet.addRow([m.title, (hkMis ? regionLabel(row.state) : stateName(row.state)), data.from, m.id === 'attendance' ? data.modules.attendance?.attendance_cutoff ?? 'No uploads for the selected month' : data.to, value.managementConfirmed && key.startsWith('Management-confirmed') ? 'Management attestation' : m.id === 'cm' && includesBulkCm ? 'Recorded calls and bulk confirmations' : 'Operational', key, count]);

      }
      if (reportedMaintenance.length) {
        const reported = book.addWorksheet('Reported maintenance');
        reported.addRow(['Region','Kind','As of','Received','Reported %','Completed tasks','Pending tasks','Total tasks','Distinct stores','Source','Basis']);
        for (const row of reportedMaintenance) reported.addRow([row.reporting_state==='TN'?'TN + PY':row.reporting_state==='KN'?'KA':row.reporting_state,row.kind,row.reported_on,row.received_on,row.reported_percentage,row.completed_tasks,row.pending_tasks,row.total_tasks,row.distinct_stores,row.source_label,row.kind==='PM'&&usingStoreMatch?'Vendor unverified; not for billing':'Source-reported only; not recorded store completion']);
        for(const imported of [importedCM,importedPM].filter(Boolean)) reported.addRow(['Imported regions total: '+imported.counted.map(s=>s==='TN'?'TN + PY':s==='KN'?'KA':s).join(', '),imported.kind,null,null,imported.percentage,imported.completed,imported.pending,imported.total,null,imported.kind==='PM'&&usingStoreMatch?'Store matched · vendor unverified · not for billing':'Client task counts','Weighted total of counted imports only; no recorded store counts mixed']);
      }
      if(usingStoreMatch){const confirmed=book.addWorksheet('QPMS confirmed PM');confirmed.addRow(['State','Scheduled','Completed','Pending','Percentage','Source']);for(const row of verifiedMaintenance.filter(r=>r.kind==='PM'))confirmed.addRow([row.reporting_state,row.total_tasks,row.completed_tasks,row.pending_tasks,row.reported_percentage,row.source_label]);}
      if (!hkMis) {
      const historical = book.addWorksheet('Historical Excel separate');
      historical.addRow(['State', 'Module', 'Snapshot date', 'Source rows', 'Metrics JSON', 'Source filename', 'Source class']);
      for (const row of data.historical_ifms?.rows || []) if ((!state || reportingState(row.state) === state) && !store) historical.addRow([row.state, row.module, row.snapshot_date || data.historical_ifms.snapshot_date, row.source_rows, JSON.stringify(row.metrics), row.source_filename, 'Excel reported, not FO verified']);
      }
      await downloadUnified(book, hkMis ? 'Retail_HK_MIS_Dashboard.xlsx' : 'Retail_Executive_Operations.xlsx');
    } catch (e) { setExportError(e.message); } finally { setExporting(false); }
  }
  async function presentation() {
    setExecutive(v => !v);
    if (!executive && root.current?.requestFullscreen) { try { await root.current.requestFullscreen(); } catch { /* In-page mode remains available. */ } }
    else if (document.fullscreenElement === root.current) await document.exitFullscreen();
  }
  const selectedGeoStates = data?.assignedStates?.filter(s => reportingState(s) === state) || [];
  const destinationScope = hkMis ? {
    month, from: period.start, to, store,
    state: selectedGeoStates.length === 1 ? selectedGeoStates[0] : state === 'TN' ? '' : state,
    hkGeographicState: store ? data?.stores.find(s => s.id === store)?.state : selectedGeoStates.length === 1 ? selectedGeoStates[0] : '',
  } : scope;
  const link = m => <ModuleLink module={m} allowed={canOpen(m.route)} scope={destinationScope} />;
  const visibleStates = model.states.filter(r => allowedRegions.includes(r.state) && (!state || r.state === state) && (!data || r.stores > 0));
  const groups = [
    { id: 'attendance', title: hkMis ? 'HK Attendance' : 'Attendance', Icon: Activity, color: '#2563eb', metrics: hkMis ? [['HK', attendance.hk, '%']] : [['HK', attendance.hk, '%'], ['MEPC', attendance.mepc, '%']], facts: attendance.counts },
    { id: 'cleaning', title: 'Deep Cleaning', Icon: Sparkles, color: '#059669', metrics: [['Submitted reports', model.modules.cleaning.value, '']], facts: model.modules.cleaning.counts },
    { id: 'training', title: hkMis ? 'HK Training' : 'Training', Icon: GraduationCap, color: '#7c3aed', metrics: [['Sessions', model.modules.training.value, '']], facts: model.modules.training.counts },
    { id: 'cm', title: 'CM/PM', Icon: Wrench, color: '#0891b2', metrics: [[importedCM?'CM · Client tasks':cm.managementConfirmed?'CM · Management confirmed':hasImportedMaintenance?'CM · Recorded stores':'CM', importedCM?importedCM.percentage:cm.value, '%',importedCM?formatReportedMaintenance:null], [importedPM?(usingStoreMatch?'PM · Store matched (unverified)':'PM · Client tasks'):hasImportedMaintenance?'PM · Recorded stores':'PM', importedPM?importedPM.percentage:model.modules.pm.value, '%',importedPM?formatReportedMaintenance:null]], facts: { ...(importedCM?{'CM completed':importedCM.completed,'CM remaining':importedCM.pending}:cm.managementConfirmed ? { 'CM confirmed completed': cm.counts['Management-confirmed completed'], 'CM confirmed remaining': cm.counts['Management-confirmed remaining'], 'CM recorded completed': cm.counts['Recorded completed'], 'CM remaining to record': cm.counts['Remaining to record'] } : { 'CM completed': cm.counts.Completed, 'CM remaining': cm.counts.Remaining }), 'PM completed': importedPM?importedPM.completed:model.modules.pm.counts.Completed, 'PM remaining': importedPM?importedPM.pending:model.modules.pm.counts.Remaining } },
    { id: 'thermography', title: 'Thermography', Icon: ScanLine, color: '#d97706', metrics: [['Client approved', model.modules.thermography.value, '']], facts: model.modules.thermography.counts },
  ].filter(g => !hkMis || modules.some(m => m.id === g.id));
  const value = (v, unit = '') => number(v) + (Number.isFinite(v) ? unit : '');
  const maintenanceValue=(kind,m,region,total=false)=>{
    const aggregate=importedMaintenance[kind];
    const imported=total?aggregate:aggregate?.states[region];
    if(imported)return formatReportedMaintenance(imported.percentage)+(kind==='pm'&&usingStoreMatch?' ‡':' †');
    return value(m[kind].value,'%')+(kind==='cm'&&m.cm.managementConfirmed?'*':'');
  };
  const coverageText=kind=>{
    const imported=importedMaintenance[kind];
    return imported?kind.toUpperCase()+': '+imported.counted.length+'/'+visibleStates.length+' regions · '+imported.counted.map(s=>s==='TN'?'TN+PY':s==='KN'?'KA':s).join(', '):kind.toUpperCase()+': recorded stores';
  };
  const columns = [
    { title: 'Attendance', fields: [['HK %', m => value(m.attendance.hk, '%')], ...(!hkMis ? [['MEPC %', m => value(m.attendance.mepc, '%')]] : [])] },
    { title: 'Deep Cleaning', fields: [['Scheduled', m => value(m.cleaning.counts.Scheduled)], ['Submitted', m => value(m.cleaning.value)], [novemberCleaningSummary ? 'Target balance' : 'Pending', m => value(m.cleaning.counts[novemberCleaningSummary ? 'Target balance' : 'Pending'])]] },
    { title: 'Training', fields: [['HK', m => value(m.training.counts['HK sessions'])], ...(!hkMis ? [['MEPC', m => value(m.training.counts['MEPC sessions'])]] : [])] },
    { title: 'CM/PM', fields: [['CM %', (m,region,total) => maintenanceValue('cm',m,region,total)], ['PM %', (m,region,total) => maintenanceValue('pm',m,region,total)]] },
    { title: 'Thermography', fields: [['Scheduled', m => value(m.thermography.counts.Scheduled)], ['Approved', m => value(m.thermography.value)], ['Awaiting', m => value(m.thermography.counts['Awaiting approval'])]] },
  ].filter((_, index) => !hkMis || index < 3);
  const currentModule = modules.find(m => m.id === selected);
  const regionLabel = s => s === 'TN' ? !hkMis || data?.assignedStates.includes('TN') && data?.assignedStates.includes('PY') ? 'TN + PY'
    : data?.assignedStates.includes('PY') ? 'PY' : 'TN' : stateName(s);
  const chart = (id, title) => {
    const imported=importedMaintenance[id];
    const chartRows=imported ? visibleStates.filter(r=>imported.states[r.state]).map(r=>({...r,modules:{...r.modules,[id]:{...r.modules[id],value:imported.states[r.state].percentage}}})) : visibleStates;
    return <div className="er-subcard"><h3>{imported?id.toUpperCase()+(id==='pm'&&usingStoreMatch?' · Store matched, vendor unverified (%)':' · Imported client tasks (%)'):title}</h3>{imported&&<p className="er-note">{coverageText(id)} · Unimported regions excluded</p>}<StateBars rows={chartRows} metric={id} reduced={reduced} labelState={hkMis ? regionLabel : undefined} /></div>;
  };
  return <div ref={root} className={'retail-executive retail-compact' + (hkMis ? ' rc-hk-mis' : '') + (executive ? ' er-presentation' : '')} data-motion={reduced ? 'reduced' : 'enabled'}>
    <header className="er-header"><div><h1>Reliance Retail Operations Dashboard</h1><p>Last refreshed: {formatTime(loaded?.key === requestKey ? loaded.refreshed : null)}</p></div><div className="er-actions"><button onClick={() => void presentation()} aria-pressed={executive}><Expand size={15} />Executive View</button><button onClick={() => setRefresh(v => v + 1)} disabled={busy}><RefreshCw size={15} />Refresh</button><button onClick={() => void exportSummary()} disabled={!data || exporting}><Download size={15} />{exporting ? 'Exporting...' : 'Export report'}</button></div></header>
    {cooView&&<section aria-label="Retail report drill-downs" className="er-card rc-section"><h2>Operations reports</h2><div className="flex flex-wrap gap-3 pt-2">{[...EXECUTIVE_MODULES.filter(m=>m.id!=='pm'),{id:'fault',title:'Fault Tracker',route:'/reliance-retail/fault-tracker'}].map(m=><div key={m.id} className="rc-link rounded-lg border border-slate-200 px-3 py-2"><ModuleLink module={m} allowed={canOpen(m.route)} scope={scope}>{m.id==='cm'?'CM/PM':m.title}</ModuleLink></div>)}</div></section>}
    <div className="er-toolbar"><label>Month<input aria-label="Reporting month" type="month" value={month} onChange={e => changeMonth(e.target.value)} /></label><label>Through<input aria-label="Reporting to" type="date" value={to || ''} min={period.start} max={period.end || period.start} onChange={e => { setCutoff(e.target.value); setError(''); }} /></label><label>State<select aria-label="Global reporting state" value={state} onChange={e => { setState(e.target.value); setStore(''); }}><option value="">All authorized states</option>{allowedRegions.map(s => <option key={s} value={s}>{regionLabel(s)}</option>)}</select></label><label>Store<select aria-label="Reporting store" value={store} onChange={e => setStore(e.target.value)}><option value="">All authorized stores</option>{store && !allStores.some(s => s.id === store) && <option value={store}>Saved store (unavailable)</option>}{allStores.map(s => <option key={s.id} value={s.id}>{s.store_code} - {s.store_name}</option>)}</select></label><button onClick={() => { setMonth(today.slice(0, 7)); setCutoff(''); setState(''); setStore(''); setError(''); }}>Reset</button></div>
    <p className="er-scope-note">{period.start} to {to || 'upcoming'} · {regionLabel(state) || 'All authorized states'}</p>{store && !hkMis && <p role="status" className="er-alert">Store filter active. State-only metrics are unavailable at store level; open the module report for details.</p>}
    {showCmConfirmation && data && canReadCmConfirmation && currentConfirmation && !includesBulkCm && <p role="status" className="er-alert">Bulk confirmations are unavailable. CM totals currently show recorded calls only.</p>}
    {busy && <RetailLoadingOverlay label="Loading authorized reports…" />}{error && <p role="alert" className="er-alert">Reports unavailable: {error}</p>}{exportError && <p role="alert">{exportError}</p>}
    <section aria-label="Monthly KPI summary" className="rc-kpis">{groups.map(g => <article className={'er-card rc-kpi er-kpi-' + g.id} key={g.id} style={{ '--rc-accent': g.color }}><h2><g.Icon size={17} />{g.title}</h2><div className="rc-values">{g.metrics.map(([label, v, unit, format]) => <div key={label}><strong aria-label={format?format(v):value(v, unit)}>{format?format(v):value(v, unit)}</strong><small>{label}</small></div>)}</div><MetricFacts counts={g.facts} />{g.id==='cm'&&(hasImportedMaintenance||storeMatchedPM.length>0)&&<div className="er-note" aria-label="Imported CM/PM coverage"><p>{coverageText('cm')}</p><p>{coverageText('pm')}</p><p>Counted imports only; not an all-region store percentage.</p>{storeMatchedPM.length>0&&<><label>PM reporting basis<select aria-label="PM reporting basis" value={usingStoreMatch?'matched':'verified'} onChange={e=>setPreferStoreMatch(e.target.value==='matched')}><option value="matched">Store matched (vendor unverified)</option><option value="verified">QPMS confirmed</option></select></label>{usingStoreMatch&&<p role="status"><strong>Vendor unverified. Not for billing.</strong></p>}</>}</div>}{g.id === 'attendance' && data?.modules?.attendance && !store && <p className="er-note">Attendance updated through: {data.modules.attendance.attendance_cutoff || 'No uploads for the selected month'}</p>}<div className="rc-link">{g.id === 'cm' ? <><span className="rc-cm-link"><ModuleLink module={EXECUTIVE_MODULES.find(m => m.id === 'cm')} allowed={canOpen('/reliance-retail/cmpm')} scope={scope}>View CM</ModuleLink></span><span className="er-kpi-pm"><ModuleLink module={EXECUTIVE_MODULES.find(m => m.id === 'pm')} allowed={canOpen('/reliance-retail/cmpm')} scope={scope}>View PM</ModuleLink></span></> : link(modules.find(m => m.id === g.id))}</div></article>)}</section>
    {reportedMaintenance.length > 0 && <section className="er-card rc-section" aria-label="Client reported maintenance">
      <h2>Client-reported CM/PM status</h2>
      <p className="er-note">Client report / management confirmation. The dashboard uses weighted counted client imports where available. Recorded store completion is kept separate.</p>
      <div className="er-table-scroll"><table><thead><tr><th>State</th><th>Activity</th><th>Reported completion</th><th>Completed tasks</th><th>Pending tasks</th><th>Total tasks</th><th>As of</th><th>Source</th></tr></thead>
      <tbody>{reportedMaintenance.map(r => <tr key={r.reporting_state+r.kind}><th>{r.reporting_state==='TN'?'TN + PY':r.reporting_state==='KN'?'KA':r.reporting_state}</th><td>{r.kind}</td><td><strong>{Number(r.reported_percentage).toFixed(2)}%</strong></td><td>{r.completed_tasks ?? '—'}</td><td>{r.pending_tasks ?? '—'}</td><td>{r.total_tasks ?? '—'}</td><td>{r.reported_on}</td><td>{r.source_label}{r.received_on !== r.reported_on ? ' · received ' + r.received_on : ''}</td></tr>)}</tbody></table></div>
    </section>}
    <section className="er-card rc-section" aria-label="Consolidated state-wise performance"><h2>Consolidated State-wise Performance</h2><div className="er-table-scroll"><table><thead><tr><th rowSpan="2">Region</th><th rowSpan="2">Authorized stores</th>{columns.map(c => <th key={c.title} colSpan={c.fields.length}>{c.title}</th>)}</tr><tr>{columns.flatMap(c => c.fields.map(([label]) => <th key={c.title + label}>{label}</th>))}</tr></thead><tbody>{visibleStates.map(r => <tr key={r.state}><th><button className="er-state-button" onClick={() => { setState(s => s === r.state ? '' : r.state); setStore(''); }}>{regionLabel(r.state)}</button></th><td>{data ? r.stores : 'N/A'}</td>{columns.flatMap(c => c.fields.map(([label, fn]) => <td key={c.title + label}>{fn(r.modules, r.state)}</td>))}</tr>)}<tr className="rc-total"><th>{state ? regionLabel(state) + ' total' : hkMis ? 'Assigned regions total' : 'Authorized South Total'}</th><td>{data ? model.stores.length : 'N/A'}</td>{columns.flatMap(c => c.fields.map(([label, fn]) => <td key={c.title + label}>{fn(model.modules, state, true)}</td>))}</tr></tbody></table></div><p className="er-note">{hasImportedMaintenance&&'† Confirmed client task counts; ‡ PM store-code matched, vendor unverified, not for billing. Unmarked CM/PM values are recorded store figures. The CM/PM total uses counted imports only, with coverage shown above; task and store counts are never mixed. '}N/A = unavailable or incomplete coverage. {novemberCleaningSummary ? 'November target balance = scheduled target minus submitted reports, including independent reports. Actual schedule pending is shown separately in the Deep Cleaning summary.' : 'Cleaning submissions may be independent.'} {!hkMis && 'Thermography approvals reflect current recorded status.'} {(cm.managementConfirmed || visibleStates.some(r=>r.modules.cm.managementConfirmed)) && ' * November CM: management-confirmed, not individual recorded calls.'} {includesBulkCm && 'December CM counts each completed store once, including bulk confirmations.'}</p></section>
    <section className="er-card rc-section" aria-label="Module performance"><div className="er-tabs" role="tablist" aria-label="Detailed performance modules">{groups.map(g => <button key={g.id} role="tab" id={'rc-tab-' + g.id} aria-controls="rc-panel" aria-selected={selected === g.id} onClick={() => setSelected(g.id)}>{g.title}</button>)}</div><div id="rc-panel" role="tabpanel" aria-labelledby={'rc-tab-' + selected}><ReportBoundary key={requestKey + state + selected + refresh}><div className="er-two">{selected === 'attendance' ? <><div className="er-subcard"><ExecutiveAttendanceTrend centralMis={centralMis} hkMis={hkMis} scopedTrend={data?.modules.attendance?.trend} scopedCutoff={data?.modules.attendance?.attendance_cutoff} geographicStates={selectedGeoStates.join(',')} cutoff={to} state={state} store={store} refresh={refresh} metric={attendanceClass} onMetric={setAttendanceClass} attendance={attendance} reduced={reduced} /></div>{chart('attendance', 'State-wise attendance')}</> : selected === 'cm' ? <>{chart('cm', (cm.managementConfirmed || visibleStates.some(r=>r.modules.cm.managementConfirmed)) ? 'CM · Management confirmed*' : 'CM · 1–15')}{chart('pm', 'PM · 16–month end')}</> : <>{chart(selected, currentModule.title + ' by state')}<div className="er-subcard"><h3>{currentModule.title} summary</h3><MetricFacts counts={model.modules[selected].counts} /><p className="er-note">{model.modules[selected].reason}</p></div></>}</div></ReportBoundary></div></section>
  </div>;
}
