import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { gurukulamEmployeeInviteError } from '../services/gurukulamEmployeeInvite.js';
const allowed = { business: 'Gurukulam', state: 'AP', userType: 'internal', enabled: true, requestedAccess: false };
test('allows only AP Gurukulam FO and its ordinary reporting hierarchy', () => {
 for (const roleKey of ['FO','OPERATIONSMANAGER','BRANCHHEAD']) {
  assert.equal(gurukulamEmployeeInviteError({...allowed, roleKey}), null);
 }
 for (const extra of [{state:'AP-1'}, {state:'AP-2'}, {userType:'client'}, {enabled:false}, {roleKey:'ADMIN'}, {requestedAccess:true}]) {
  assert.ok(gurukulamEmployeeInviteError({...allowed, roleKey:'FO', ...extra}));
 }
 for (const business of ['Reliance Retail', 'NIMS', 'Standalone']) {
  assert.equal(gurukulamEmployeeInviteError({business,enabled:false, requestedAccess:true}), null);
 }
});
test('normal work mapping and password invite remain after the new guard; hierarchy role checks remain mandatory', () => {
 const server = readFileSync(new URL('../server.js',import.meta.url),'utf8');
 const handler = server.slice(server.indexOf("      const body = request.body || {};\n      if (String(body.business || '').trim().toLowerCase() === 'gurukulam')"));
 assert.match(handler,/gurukulamEmployeeInviteError[\s\S]*?validateCreateUserBody\(validationBody\)[\s\S]*?buildCreateHierarchyMetadata\(client, validationBody, employeeCode\)[\s\S]*?createInvitedAuthUser\(client/);
 assert.match(server,/operationsManager = optionByCode\(options.operationsManagers, reportingManagerCode\);\s*if \(!operationsManager\) throw/);
 assert.match(server,/branchHead = optionByCode\(options.branchHeads, reportingManagerCode\);\s*if \(!branchHead\) throw/);
 assert.match(server,/const gmLevelOptions = ifmsBusiness \? options.southHeads : options.gms/);
});
