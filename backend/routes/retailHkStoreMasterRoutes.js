import express from 'express';
import {hkStoreMasterCommand} from '../services/retailHkStoreMasterService.js';
export function createRetailHkStoreMasterRouter({getClient,environment=process.env}){
 const router=express.Router();
 const run=(action,body=false)=>async(req,res)=>{try{res.json({ok:true,result:await hkStoreMasterCommand(getClient(),req.profile,req.authUser,action,body?req.body:req.query,environment)});}catch(e){res.status(e.statusCode||503).json({ok:false,message:e.message});}};
 router.get('/',run('list'));router.get('/details',run('details'));router.get('/export',run('export'));
 router.post('/save',express.json({limit:'12kb'}),run('save',true));
 router.post('/history-proposals',express.json({limit:'12kb'}),run('history-proposal',true));
 return router;
}
