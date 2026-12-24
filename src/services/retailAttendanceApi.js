import { authenticatedApiRequest } from './api.js';
const base = '/api/reliance-retail/attendance';
async function request(config) { return (await authenticatedApiRequest(config)).data; }
export const retailAttendanceApi = {
  centralSummary: async (params, {signal} = {})=>({report:(await request({url:'/api/reliance-retail/mis/central-standard/attendance',params,signal})).result}),
  centralEmployees: async params=>({rows:(await request({url:'/api/reliance-retail/mis/central-standard/attendance/employees',params})).result}),
  centralExceptions: async (params, {signal} = {})=>({report:(await request({url:'/api/reliance-retail/mis/central-standard/attendance/exceptions',params,signal})).result}),
  history: params => request({ url: `${base}/history`, params }),
  mepcEmployees: async params=>({rows:(await request({url:'/api/reliance-retail/mis/mepc-standard/attendance/employees',params})).result}),
  mepcExceptions: async (params, {signal} = {})=>({report:(await request({url:'/api/reliance-retail/mis/mepc-standard/attendance/exceptions',params,signal})).result}),
  mepcStandardSummary: async (params, {signal} = {}) => ({ report:(await request({url:'/api/reliance-retail/mis/mepc-standard/attendance',params,signal})).result }),
  hkStandardSummary: async (params, {signal} = {}) => ({ report:(await request({url:'/api/reliance-retail/mis/hk-standard/attendance',params,signal})).result }),
  summary: (params, {signal} = {}) => request({ url: `${base}/summary`, params, signal }),
  exceptions: (params, {signal} = {}) => request({ url: `${base}/exceptions`, params, signal }),
  employees: params => request({ url: `${base}/employees`, params }),
  preview: file => request({ method: 'POST', url: `${base}/preview`, data: file,
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, timeout: 120000 }),
  commit: data => request({ method: 'POST', url: `${base}/commit`, data }),
};
