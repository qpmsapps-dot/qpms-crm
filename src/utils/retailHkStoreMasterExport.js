import ExcelJS from 'exceljs';
import {downloadUnified} from './retailWorkbookDownload.js';
// ExcelJS stores these as string cells, not formula objects. Prefix spreadsheet
// control characters as defense in depth for subsequent CSV conversions.
export const safeStoreText=value=>/^[\s]*[=+@-]/.test(String(value??''))?"'"+String(value):String(value??'');
export function buildHkStoreMasterExport(data){
 const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Store Master');
 sheet.addRow(['Store Code','Store Name','Store Format','Region','City','HK AOP','MEPC AOP','Status','Assigned FO','Zone','GPS Status','Last Updated','Corrected Store Code']);
 for(const r of data.rows)sheet.addRow([safeStoreText(r.store_code),safeStoreText(r.store_name),safeStoreText(r.store_format),r.state,safeStoreText(r.city),r.hk_aop==null?null:Number(r.hk_aop),r.mepc_aop==null?null:Number(r.mepc_aop),r.status,safeStoreText(r.assigned_fo),safeStoreText(r.zone),r.gps_status,r.updated_at?new Date(r.updated_at):null,safeStoreText(r.preferred_store_code||r.store_code)]);
 sheet.views=[{state:'frozen',ySplit:1}];sheet.columns.forEach((c,i)=>{c.width=i===1?38:21;});sheet.getColumn(1).numFmt=sheet.getColumn(13).numFmt='@';sheet.getColumn(6).numFmt=sheet.getColumn(7).numFmt='0.00##';sheet.getColumn(12).numFmt='dd-mmm-yyyy hh:mm';sheet.getRow(1).font={bold:true};sheet.autoFilter={from:'A1',to:'M'+(data.rows.length+1)};
 const summary=book.addWorksheet('Regional AOP');summary.addRow(['Region','Stores','Active-store HK AOP','Active-store MEPC AOP','AOP Pending']);for(const r of data.regions||[])summary.addRow([r.state,Number(r.stores),r.hk_aop==null?null:Number(r.hk_aop),r.mepc_aop==null?null:Number(r.mepc_aop),Number(r.pending)]);summary.columns.forEach(c=>{c.width=27;});summary.getColumn(3).numFmt=summary.getColumn(4).numFmt='0.00##';return book;
}
export const downloadHkStoreMaster=data=>downloadUnified(buildHkStoreMasterExport(data),'Reliance-Retail-Store-Master.xlsx');
