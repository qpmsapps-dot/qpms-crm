import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  canCheckGurukulamFoTracking, gurukulamFoTrackingEnabled, gurukulamFoTrackingPath, gurukulamTrackingDate,
  isGurukulamFoTrackingPath, readTrackingOfficers, validTrackingLocation,
} from '../src/utils/gurukulamFoTracking.js';

test('tracking is off without Vite configuration and grants no role-only web access', () => {
  assert.equal(gurukulamFoTrackingEnabled, false);
  assert.equal(canCheckGurukulamFoTracking(null), false);
  assert.equal(canCheckGurukulamFoTracking({ id: 'demo', authProvider: 'supabase', isDemoReadOnly: true }), false);
  assert.equal(canCheckGurukulamFoTracking({ id: 'signed-in', authProvider: 'supabase' }), true);
  assert.equal(isGurukulamFoTrackingPath(gurukulamFoTrackingPath + '/'), true);
  assert.equal(isGurukulamFoTrackingPath(gurukulamFoTrackingPath + '/other'), false);
  assert.equal(isGurukulamFoTrackingPath('/hospital-ticketing/gurukulam'), false);
});

test('report date boundary is midnight IST, not browser timezone', () => {
  assert.equal(gurukulamTrackingDate(new Date('2026-12-21T18:29:59Z')), '2026-12-21');
  assert.equal(gurukulamTrackingDate(new Date('2026-12-21T18:30:00Z')), '2026-12-22');
});

test('unknown, malformed or zero-default location is not presented as real tracking', () => {
  const recorded_at = '2026-12-21T03:01:00Z';
  assert.equal(Boolean(validTrackingLocation(null)), false);
  assert.equal(validTrackingLocation({ latitude: 0, longitude: 0, recorded_at }), false);
  assert.equal(validTrackingLocation({ latitude: 17.1, longitude: 200, recorded_at }), false);
  assert.equal(validTrackingLocation({ latitude: 17.1, longitude: 83.1, recorded_at }), true);
  const item = { id: 'fo', name: 'Synthetic FO', status: 'not_started', school_visits: [] };
  assert.equal(readTrackingOfficers({ officers: [item] })[0].last_location, null);
  assert.throws(() => readTrackingOfficers({ officers: [{ ...item, status: 'invented' }] }), /Invalid Field Officer/);
});

test('tracking reports actual school check-in/out events without manufacturing a checkout', () => {
  const started_at = '2026-12-21T03:00:00Z';
  const checked_in_at = '2026-12-21T04:10:00Z';
  const officer = {
    id: 'fo', name: 'Synthetic FO', status: 'on_duty', started_at,
    school_visits: [
      { id: 'closed', school: 'Synthetic School A', checked_in_at: '2026-12-21T03:30:00Z', checked_out_at: '2026-12-21T04:00:00Z' },
      { id: 'open', school: 'Synthetic School B', checked_in_at },
    ],
  };
  const [row] = readTrackingOfficers({ officers: [officer] });
  assert.equal(row.started_at, started_at);
  assert.equal(row.ended_at, null);
  assert.equal(row.school_visits[0].id, 'open');
  assert.equal(row.school_visits[0].checked_out_at, null);
  assert.equal(row.school_visits[1].checked_out_at, '2026-12-21T04:00:00Z');
  assert.throws(() => readTrackingOfficers({ officers: [{
    ...officer, school_visits: [{ id: 'invalid', school: 'Synthetic School', checked_in_at, checked_out_at: started_at }],
  }] }), /Invalid school visit/);
});

test('only the tracking path uses the separate verified ACL and exposes no operator writes', async () => {
  const layout = await readFile(new URL('../src/layouts/MainLayout.jsx', import.meta.url), 'utf8');
  const page = await readFile(new URL('../src/pages/client-ticketing/GurukulamFoTrackingPage.jsx', import.meta.url), 'utf8');
  assert.match(layout, /tracking && !trackingAccess\.allowed/);
  assert.match(layout, /!tracking && !isGurukulamTicketRoute\(location.pathname\)/);
  assert.match(layout, /!tracking && !canAccessRoute\(user, location.pathname\)/);
  assert.match(layout, /\{showChecklistNav && <Link/);
  assert.match(page, /authenticatedApiRequest\(\{ url: gurukulamFoTrackingApi/);
  assert.doesNotMatch(page, /method:|navigator\.geolocation|localStorage/);
});

test('distance and checklist states preserve unavailable data instead of defaulting to zero', () => {
  const officer={id:'fo',name:'Synthetic FO',status:'ended',school_visits:[{
    id:'v',school:'Synthetic School',checked_in_at:'2026-12-21T04:00:00Z',checklist_submitted:false
  }]};
  const [missing]=readTrackingOfficers({officers:[officer]});
  assert.equal(missing.measured_km,null);
  assert.equal(missing.distance_status,'pending');
  assert.equal(missing.school_visits[0].checklist_submitted,false);
  const [partial]=readTrackingOfficers({officers:[{...officer,measured_km:19.6,distance_status:'partial'}]});
  assert.equal(partial.measured_km,19.6);
  assert.equal(partial.distance_status,'partial');
  const [zero]=readTrackingOfficers({officers:[{...officer,measured_km:0,distance_status:'measured'}]});
  assert.equal(zero.measured_km,0);
  assert.equal(readTrackingOfficers({officers:[{...officer,measured_km:-1}]})[0].measured_km,null);
});
test('an interrupted visit stays missing checkout after a day restart', () => {
  const [row] = readTrackingOfficers({ officers: [{ id:'fo', name:'FO', status:'on_duty', restart_count:1, school_visits:[{id:'v',school:'School',checked_in_at:'2026-12-22T03:00:00Z',checked_out_at:null,interrupted_at:'2026-12-22T03:10:00Z'}]}] });
  assert.equal(row.restart_count,1);
  assert.equal(row.school_visits[0].checked_out_at,null);
  assert.equal(row.school_visits[0].interrupted_at,'2026-12-22T03:10:00Z');
});
