import { authenticatedApiRequest } from './api.js';
const base = '/api/reliance-retail/attendance';
async function request(config) { return (await authenticatedApiRequest(config)).data; }
export const retailAttendanceApi = {
  centralSummary: async params=>({report:(await request({url:'/api/reliance-retail/mis/central-standard/attendance',params})).result}),
  centralEmployees: async params=>({rows:(await request({url:'/api/reliance-retail/mis/central-standard/attendance/employees',params})).result}),
  centralExceptions: async params=>({report:(await request({url:'/api/reliance-retail/mis/central-standard/attendance/exceptions',params})).result}),
  history: params => request({ url: `${base}/history`, params }),
  mepcEmployees: async params=>({rows:(await request({url:'/api/reliance-retail/mis/mepc-standard/attendance/employees',params})).result}),
  mepcExceptions: async params=>({report:(await request({url:'/api/reliance-retail/mis/mepc-standard/attendance/exceptions',params})).result}),
  mepcStandardSummary: async params => ({ report:(await request({url:'/api/reliance-retail/mis/mepc-standard/attendance',params})).result }),
  hkStandardSummary: async params => ({ report:(await request({url:'/api/reliance-retail/mis/hk-standard/attendance',params})).result }),
  summary: params => request({ url: `${base}/summary`, params }),
  exceptions: params => request({ url: `${base}/exceptions`, params }),
  employees: params => request({ url: `${base}/employees`, params }),
  preview: file => request({ method: 'POST', url: `${base}/preview`, data: file,
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, timeout: 120000 }),
  commit: data => request({ method: 'POST', url: `${base}/commit`, data }),
};
