'use strict';
// Read-only SV3 adapter. Column names are configured, values are always bound parameters.
const fs=require('node:fs'),path=require('node:path');
function identifier(value){if(typeof value!=='string'||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value))throw Error('Invalid SQL identifier: '+value);return '"'+value+'"';}
function readHistory(config,request,baseDir=__dirname){
 if(!config.path)throw Error('Chưa cấu hình đường dẫn database của SV2 trong database.json');
 if(!request || typeof request.request_id!=='string' || typeof request.device_id!=='string' ||
  !Number.isFinite(request.from)||!Number.isFinite(request.to)||request.from>request.to)throw Error('Yêu cầu lịch sử không hợp lệ');
 const scale=config.timestamp_scale||1;if(![1,1000].includes(scale))throw Error('timestamp_scale chỉ hỗ trợ epoch milliseconds(1) hoặc seconds(1000)');
 const dbPath=path.resolve(baseDir,config.path);if(!fs.existsSync(dbPath))throw Error('Không tìm thấy database: '+dbPath);
 const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1000});
 try{
  db.exec('PRAGMA query_only=ON');
  function query(mapping,required,limit){
   for(const key of required)if(!mapping?.columns?.[key])throw Error('Thiếu ánh xạ cột '+key);
   const columns=Object.entries(mapping.columns).filter(([,value])=>!!value).map(([key,value])=>identifier(value)+' AS '+identifier(key)).join(',');
   const sql='SELECT '+columns+' FROM '+identifier(mapping.table)+' WHERE '+identifier(mapping.columns.device_id)+' = ? AND '+identifier(mapping.columns.timestamp)+' BETWEEN ? AND ? ORDER BY '+identifier(mapping.columns.timestamp)+' ASC LIMIT ?';
   const rows=db.prepare(sql).all(request.device_id,request.from/scale,request.to/scale,limit+1).map(row=>({...row,timestamp:row.timestamp*scale}));
   const truncated=rows.length>limit;return {rows:rows.slice(0,limit),truncated};
  }
  const limit=Number.isInteger(request.limit)?Math.min(10000,Math.max(1,request.limit)):10000;
  const samples=query(config.sensors,['timestamp','device_id','weight_kg','stock_qty'],limit);
  const events=query(config.alerts,['timestamp','device_id','kind','detail'],2000);
  return {request_id:request.request_id,samples:samples.rows,events:events.rows,truncated:samples.truncated||events.truncated};
 }finally{db.close();}
}
module.exports={readHistory};
