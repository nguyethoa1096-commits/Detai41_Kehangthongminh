/* Loaded before Angular widget code. Also exercised by node:test. */
(function(root){
 'use strict';
 function analytics(rows, stale, status, gapMs) {
  let run=[];
  for (const r of rows) {
   if (!r.sensor_ok) {run=[];continue;}
   const prev=run[run.length-1];
   if (prev && (r.stock_qty>prev.stock_qty || r.timestamp-prev.timestamp>gapMs)) run=[];
   run.push(r);
  }
  const unavailable=reason=>({rate:null,eta:null,reason});
  if (stale || status==='fault' || status==='offline' || status==='anomaly') return unavailable('Dữ liệu trực tiếp lỗi/quá hạn hoặc có bất thường');
  if (run.length<3) return unavailable('Cần ít nhất 3 mẫu sau bổ sung/mất dữ liệu');
  const first=run[0],last=run[run.length-1],dt=last.timestamp-first.timestamp,delta=first.stock_qty-last.stock_qty;
  if (dt<60000) return unavailable('Cần quan sát ít nhất 60 giây');
  if (delta<=0) return unavailable('Chưa có mức giảm tồn để ước tính');
  const rate=delta/(dt/3600000);
  return {rate,eta:last.stock_qty/rate,reason:'Từ '+run.length+' mẫu hợp lệ sau bổ sung/mất dữ liệu'};
 }
 function csv(headers,rows) {
  const cell=v=>{
   let s=v===null||v===undefined?'':String(v);
   if (/^[\s]*[=+@-]/.test(s)) s="'"+s;
   return '"'+s.replace(/"/g,'""')+'"';
  };
  return '\uFEFF'+[headers,...rows].map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
 }
 function chart(rows,key){
  const valid=rows.filter(r=>typeof r[key]==='number' && Number.isFinite(r[key]) &&
   (!['stock_qty','weight_kg'].includes(key)||r.sensor_ok));
  if(!valid.length)return {segments:[],max:1,min:0,first:'',last:''};
  const min=Math.min(0,...valid.map(r=>r[key])),max=Math.max(min+1,...valid.map(r=>r[key]));
  const first=valid[0].timestamp,last=valid[valid.length-1].timestamp,segments=[];
  let segment=[],previous=null;
  const stride=Math.max(1,Math.ceil(valid.length/300));
  for(let i=0;i<valid.length;i++){
   const r=valid[i];
   if(previous && r.timestamp-previous.timestamp>30000){if(segment.length)segments.push(segment.join(' '));segment=[];}
   if(i%stride===0||i===valid.length-1)segment.push((45+(r.timestamp-first)/Math.max(1,last-first)*835)+','+(175-(r[key]-min)/(max-min)*150));
   previous=r;
  }
  if(segment.length)segments.push(segment.join(' '));
  return {segments,max,min,first:new Date(first).toLocaleTimeString('vi-VN'),last:new Date(last).toLocaleTimeString('vi-VN')};
 }
 root.sv3Analytics=analytics;root.sv3CSV=csv;
 root.sv3Chart=chart;
 if(typeof module!=='undefined')module.exports={analytics,csv,chart};
})(typeof window!=='undefined'?window:globalThis);
