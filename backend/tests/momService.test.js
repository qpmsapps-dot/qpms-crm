import assert from 'node:assert/strict';
import test from 'node:test';
import { createMomAttachmentUploadUrl, listMomStatuses } from '../services/momService.js';

const profile = { id: '11111111-1111-4111-8111-111111111111', employee_code: 'FO/001', role: 'FO', status: 'Active', is_active: true };
const momId = '22222222-2222-4222-8222-222222222222';
const attachmentId = '33333333-3333-4333-8333-333333333333';

function attachmentClient() {
  const tables = {
    visit_moms: [{ id: momId, employee_code: 'FO/001', status: 'draft' }],
    mom_attachments: [],
  };
  let insertCount = 0;
  let updateCount = 0;
  const client = {
    from(table) {
      let selected = [...tables[table]];
      let updatePayload = null;
      const builder = {
        select() { return builder; },
        eq(column, value) { selected = selected.filter((row) => row[column] === value); return builder; },
        maybeSingle: async () => ({ data: selected[0] || null, error: null }),
        insert: async (row) => { insertCount += 1; tables[table].push({ ...row }); return { error: null }; },
        update(payload) { updatePayload = payload; return builder; },
        then(resolve) {
          if (updatePayload) {
            updateCount += 1;
            for (const row of selected) Object.assign(row, updatePayload);
          }
          return Promise.resolve({ error: null }).then(resolve);
        },
      };
      return builder;
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, 'dme-mom-private');
        return { createSignedUploadUrl: async (path) => ({ data: { signedUrl: `signed:${path}`, token: 'token' }, error: null }) };
      },
    },
  };
  return { client, tables, counts: () => ({ insertCount, updateCount }) };
}

test('attachment upload retry reuses one private record and sanitized path', async () => {
  const fake = attachmentClient();
  const input = { id: attachmentId, attachment_type: 'signed_mom', file_name: '../signed MoM.pdf', mime_type: 'application/pdf', file_size: 100 };
  const first = await createMomAttachmentUploadUrl(fake.client, profile, momId, input);
  const second = await createMomAttachmentUploadUrl(fake.client, profile, momId, { ...input, file_size: 120 });
  assert.equal(first.attachment_id, attachmentId);
  assert.equal(second.attachment_id, attachmentId);
  assert.equal(fake.tables.mom_attachments.length, 1);
  assert.deepEqual(fake.counts(), { insertCount: 1, updateCount: 1 });
  assert.match(first.storage_path, /^mom\/FO_001\//);
  assert.doesNotMatch(first.storage_path, /\.\./);
  assert.equal(fake.tables.mom_attachments[0].file_size, 120);
});

test('attachment upload rejects unsupported MIME and cross-owner access', async () => {
  const fake = attachmentClient();
  await assert.rejects(
    () => createMomAttachmentUploadUrl(fake.client, profile, momId, { id: attachmentId, attachment_type: 'signed_mom', file_name: 'x.exe', mime_type: 'application/octet-stream', file_size: 10 }),
    { code: 'unsupported_attachment' },
  );
  await assert.rejects(
    () => createMomAttachmentUploadUrl(fake.client, { ...profile, employee_code: 'OTHER' }, momId, { id: attachmentId, attachment_type: 'signed_mom', file_name: 'x.pdf', mime_type: 'application/pdf', file_size: 10 }),
    { code: 'mom_forbidden' },
  );
});


test('batched own visit status includes workflow/deletion and preserves legacy fields', async () => {
  const ownVisit='owned-visit', foreignVisit='foreign-visit', emptyVisit='owned-no-mom', deniedVisit='unentitled-visit';
  const tables={
    fo_site_visits:[
      {id:ownVisit,store_id:'hospital',employee_code:profile.employee_code},
      {id:foreignVisit,store_id:'hospital',employee_code:'OTHER'},
      {id:emptyVisit,store_id:'hospital',employee_code:profile.employee_code},
      {id:deniedVisit,store_id:'retail',employee_code:profile.employee_code},
    ],
    store_master:[{id:'hospital',business:'DME',client_name:'Hospital'},{id:'retail',business:'Retail',client_name:'Shop'}],
    mom_business_capabilities:[{business_key:'DME',client_key:'',is_enabled:true}],
    visit_moms:[
      {id:'owned-mom',site_visit_id:ownVisit,employee_code:profile.employee_code,status:'submitted',
        workflow_status:'DELETED',deleted_at:'2026-12-29T00:00:00Z',follow_up_required:true,follow_up_date:'2027-01-02'},
      {id:'foreign-mom',site_visit_id:foreignVisit,employee_code:'OTHER',status:'draft',workflow_status:'DRAFT'},
      {id:'unentitled-mom',site_visit_id:deniedVisit,employee_code:profile.employee_code,status:'draft'},
    ],
  };
  const calls=[];
  const client={from(table){
    const call={table,projection:null,filters:[]};calls.push(call);
    let rows=[...tables[table]];let cols;
    const builder={
      select(fields){cols=fields.split(',');call.projection=cols;return builder;},
      eq(field,value){call.filters.push([field,value]);rows=rows.filter(r=>r[field]===value);return builder;},
      in(field,values){call.filters.push([field,values]);rows=rows.filter(r=>values.includes(r[field]));return builder;},
      then(resolve){return Promise.resolve({data:rows.map(r=>Object.fromEntries(cols.map(c=>[c,r[c]]))),error:null}).then(resolve);},
    };
    return builder;
  }};
  const result=await listMomStatuses(client,profile,{site_visit_ids:[ownVisit,foreignVisit,emptyVisit,deniedVisit].join(',')});
  assert.equal(calls.length,4);
  assert.deepEqual(calls.find(c=>c.table==='visit_moms').filters,[
    ['employee_code',profile.employee_code],['site_visit_id',[ownVisit,emptyVisit,deniedVisit]],
  ]);
  assert.equal(result.length,2);
  const owned=result.find(x=>x.id==='owned-mom');
  assert.equal(owned.status,'submitted'); // Legacy response remains compatible.
  assert.equal(owned.workflow_status,'DELETED');
  assert.equal(owned.deleted_at,'2026-12-29T00:00:00Z');
  assert.equal(owned.follow_up_required,true);
  assert.equal(owned.follow_up_date,'2027-01-02');
  assert.deepEqual(result.find(x=>x.site_visit_id===emptyVisit),{id:'',site_visit_id:emptyVisit,status:'not_added'});
  assert.ok(!result.some(x=>x.id==='foreign-mom'||x.id==='unentitled-mom'));
});
