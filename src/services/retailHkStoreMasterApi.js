import {authenticatedApiRequest} from './api.js';
const base='/api/reliance-retail/mis/store-master';
const get=async(path,params)=>(await authenticatedApiRequest({url:base+path,params})).data.result;
export const hkStoreMasterApi={list:params=>get('',params),details:id=>get('/details',{id}),export:params=>get('/export',params),save:async data=>(await authenticatedApiRequest({method:'POST',url:base+'/save',data})).data.result,historyProposal:async data=>(await authenticatedApiRequest({method:'POST',url:base+'/history-proposals',data})).data.result};
