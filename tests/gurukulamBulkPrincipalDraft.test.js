import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const source = '10000000-0000-4000-8000-000000000001';
const readSql = name => readFile(new URL('../supabase/proposals/'+name,import.meta.url),'utf8');

test('bulk principal intake binds unique master schools, excludes review rows, and never overwrites drafts', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.profiles (id uuid primary key, is_active bool, web_access_enabled bool, role text, status text);
      insert into public.profiles values ('${source}',true,true,'Admin','active');
    `);
    await db.exec(await readSql('ap_gurukulam_principal_draft_import_only.sql'));
    await db.exec(await readSql('ap_gurukulam_principal_registration_schools.sql'));
    await db.exec(`
      insert into gurukulam.schools(code,client_code,district,name,active) values
        ('A','AP_GURUKULAM','Demo district','Demo A',false),
        ('B','AP_GURUKULAM','Demo district','Demo B',false),
        ('C','AP_GURUKULAM','Demo district','Demo C',false),
        ('D','AP_GURUKULAM','Demo district','Demo C',false),
        ('E','AP_GURUKULAM','Demo district','Demo E',false),
        ('F','AP_GURUKULAM','Demo district','Demo F',false),
        ('G','AP_GURUKULAM',null,'Missing district',false);
    `);
    const call = async (commit, data) => (await db.query(
      'select public.gurukulam_bulk_principal_drafts($1,$2,$3) as result',
      [source,commit,JSON.stringify(data)]
    )).rows[0].result.rows;
    const candidates = [
      {source_row:1,district:'  Demo   District',school_name:'DEMO A ',full_name:'Synthetic One',mobile:'+919000000001'},
      {source_row:2,district:'Demo district',school_name:'Demo B',full_name:'Synthetic Two',mobile:'+919000000002'},
      {source_row:3,district:'Demo district',school_name:'Demo C',full_name:'Synthetic Three',mobile:'+919000000003'},
      {source_row:4,district:'Other',school_name:'Other School',full_name:'Synthetic Four',mobile:'+919000000004'},
      {source_row:5,district:'Demo district',school_name:'Demo E',full_name:'Duplicate One',mobile:'+919000000005'},
      {source_row:6,district:'Demo district',school_name:'Demo F',full_name:'Duplicate Two',mobile:'+919000000005'},
      {source_row:7,district:'Demo district',school_name:'Missing School',full_name:'Invalid One',mobile:null},
    ];
    await db.exec('set role service_role');
    const schoolOptions = () => db.query('select * from public.gurukulam_principal_draft_schools($1)', [source]);
    const schools = (await schoolOptions()).rows;
    assert.equal(schools.length, 6);
    assert.deepEqual(schools[0], {code:'A',name:'Demo A',district:'Demo district'});
    const preview = await call(false,candidates);
    assert.deepEqual(preview.map(row=>row.status),['ready','ready','ambiguous_school','school_not_found','duplicate_mobile','duplicate_mobile','invalid_row']);
    assert.deepEqual(preview[0],{source_row:1,status:'ready',school_code:'A'});
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::integer n from gurukulam.principal_registrations')).rows[0].n,0);
    await db.exec('set role service_role');
    const selected = candidates.map((row,index)=>({...row,expected_school_code:index===0?'A':index===1?'MISMATCH':null}));
    const committed = await call(true,selected);
    assert.equal(committed[0].status,'saved');
    assert.equal(committed[1].status,'review_required');
    assert.equal((await call(true,selected))[0].status,'already_saved');
    assert.equal((await call(false,[{...candidates[0],full_name:'Changed identity'}]))[0].status,'existing_draft_conflict');
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::integer n from gurukulam.principal_registrations')).rows[0].n,1);
    assert.equal((await db.query('select count(*)::integer n from gurukulam.schools where active')).rows[0].n,0);
    assert.deepEqual((await db.query("select tablename from pg_tables where schemaname='gurukulam' order by tablename")).rows.map(row=>row.tablename), ['clients','principal_registrations','schools']);
    await db.exec("update public.profiles set role='FO'");
    await db.exec('set role service_role');
    await assert.rejects(schoolOptions(),{code:'42501'});
    await assert.rejects(call(false,candidates),/active platform admin/);
    await db.exec('reset role');
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select * from gurukulam.principal_registrations'),/permission denied/);
    await assert.rejects(schoolOptions(),/permission denied/);
    await assert.rejects(call(false,candidates),/permission denied/);
  } finally { await db.close(); }
});
