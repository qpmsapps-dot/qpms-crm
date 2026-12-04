import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'vite';import {chromium} from '@playwright/test';
test('email-only edit keeps the verified Kerala assignment rather than unsaved form changes',{timeout:90000},async()=>{
Object.assign(process.env,{VITE_ENABLE_DEMO_AUTH:'true',VITE_APP_MODE:'demo',VITE_SUPABASE_URL:'',VITE_SUPABASE_ANON_KEY:'',VITE_API_URL:'http://127.0.0.1:4999'});
const entry=`import React from 'react';import {createRoot} from 'react-dom/client';import Form from '/src/components/user-management/UserFormDrawer.jsx';import '/src/index.css';const initial={id:'qa-user',authUserId:'qa-auth-user',raw:{role:'MIS_HK'},role:'MIS_HK',employeeCode:'LOCAL-HK-QA',fullName:'Local HK QA',email:'local@example.invalid',mobile:'9999999999',business:'Reliance Retail',state:'KL',isActive:true,webAccess:true,mobileAccess:true,hierarchy:{coo_employee_code:'QA-COO'}};createRoot(document.getElementById('root')).render(React.createElement(Form,{open:true,mode:'edit',initialUser:initial,busy:false,onClose:()=>{},onSave:payload=>{window.savedPayload=payload;}}));`;
const server=await createServer({cacheDir:'/tmp/qpms-email-qa',plugins:[{name:'email-qa',resolveId(id){if(id==='virtual:email-qa')return '\0email-qa';},load(id){if(id==='\0email-qa')return entry;},configureServer(s){s.middlewares.use('/__email_qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/__email_qa','<html><body><div id="root"></div><script type="module" src="/@id/__x00__email-qa"></script></body></html>'));});}}],server:{host:'127.0.0.1',port:0},logLevel:'error'});
await server.listen();const browser=await chromium.launch({headless:true,...(process.env.HK_MIS_CHROMIUM_PATH?{executablePath:process.env.HK_MIS_CHROMIUM_PATH,args:['--no-sandbox']}:{} )});const page=await browser.newPage();await page.addInitScript(()=>{sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-token');localStorage.setItem('qpms-crm-auth-user',JSON.stringify({role:'Admin',is_demo:true,isDemo:true}));});const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/**',route=>{const u=new URL(route.request().url());if(u.pathname.endsWith('/mis/assignments'))return route.fulfill({json:{ok:true,result:{assignments:[{profile_id:'qa-user',role:'MIS_HK',states:['KL'],revision:1}]}}});return route.fulfill({json:{ok:true,exists:false,available:true,roles:[],modules:[],clients:[],business_verticals:[]}});});
try {await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/__email_qa');
await page.getByRole('checkbox',{name:'KL',exact:true}).waitFor();
await page.waitForFunction(()=>[...document.querySelectorAll('input[type=checkbox]')].some(e=>e.checked&&e.labels[0]?.textContent.trim()==='KL'));
await page.getByRole('textbox',{name:/^email/i}).fill('target@example.invalid');
const save=page.getByRole('button',{name:'Save sign-in email only',exact:true});
await save.click();
await page.getByRole('alert').filter({hasText:'Enter the MIS assignment audit reason'}).waitFor();
assert.equal(await page.evaluate(()=>window.savedPayload),undefined);
await page.getByRole('textbox',{name:/MIS assignment audit reason/i}).fill('Correct sign-in email');
await page.getByRole('checkbox',{name:'KA',exact:true}).check();
await save.click();
await page.waitForFunction(()=>window.savedPayload,{},{timeout:8000});
assert.deepEqual(await page.evaluate(()=>window.savedPayload),{
 email:'target@example.invalid',retail_mis_states:['KL'],retail_mis_revision:1,retail_mis_reason:'Correct sign-in email'
});
assert.deepEqual(errors,[]);
} finally {await browser.close();await server.close();}
});
