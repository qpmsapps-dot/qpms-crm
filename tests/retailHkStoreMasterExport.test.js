import test from 'node:test';import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {buildHkStoreMasterExport} from '../src/utils/retailHkStoreMasterExport.js';
test('curated Excel preserves text codes, numeric zero/four decimals, blank NULL and regional summaries without formulas',async()=>{
 const rows=[{store_code:'0012',preferred_store_code:'NEW-0012',store_name:'=HYPERLINK("evil")',state:'AP-1',hk_aop:null,mepc_aop:0,status:'Active',metadata:{private:'excluded'}},{store_code:'0013',store_name:'Safe',state:'AP-2',hk_aop:2.1234,mepc_aop:0.05,status:'Inactive'}];
 const bytes=await buildHkStoreMasterExport({rows,regions:[{state:'AP-1',stores:1,hk_aop:null,mepc_aop:0,pending:1},{state:'AP-2',stores:1,hk_aop:2.1234,mepc_aop:0.05,pending:0}]}).xlsx.writeBuffer();
 const book=new ExcelJS.Workbook();await book.xlsx.load(bytes);const sheet=book.getWorksheet('Store Master');assert.equal(sheet.getCell('A2').value,'0012');assert.equal(sheet.getCell('M2').value,'NEW-0012');assert.equal(sheet.getCell('M3').value,'0013');assert.equal(sheet.getCell('B2').value,"'=HYPERLINK(\"evil\")");assert.equal(sheet.getCell('F2').value,null);assert.equal(sheet.getCell('G2').value,0);assert.equal(sheet.getCell('F3').value,2.1234);assert.equal(sheet.rowCount,3);assert.equal(book.getWorksheet('Regional AOP').getCell('A3').value,'AP-2');
 for(const ws of book.worksheets)ws.eachRow(r=>r.eachCell(c=>assert.notEqual(c.type,ExcelJS.ValueType.Formula)));
 assert.ok(!JSON.stringify(sheet.getRow(1).values).includes('metadata'));
});
