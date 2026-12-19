'use strict';
const fs=require('node:fs'),path=require('node:path');
const config=JSON.parse(fs.readFileSync(path.join(__dirname,'config.json'),'utf8'));
if (!['string','json'].includes(config.command_format)) throw Error('command_format must be string/json');
if (config.capacity_qty!==null && (!Number.isInteger(config.capacity_qty)||config.capacity_qty<1)) throw Error('Invalid capacity');
const engine=fs.readFileSync(path.join(__dirname,'engine.js'),'utf8').replace(/if \(typeof module[^\n]+/,'');
const browser=fs.readFileSync(path.join(__dirname,'browser-logic.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'dashboard.html'),'utf8').replace('<script>','<script>\n'+browser+'\n');
const tab='sv3_final_tab',fn='sv3_final_engine',broker='sv3_final_broker';
const flow=[
 {id:tab,type:'tab',label:'SV3 | KỆ HÀNG — APPLICATION',disabled:false,info:'Đề tài 41 / Nhóm 18. capacity_qty chưa biết: không tự tính %. Xem HUONG_DAN.txt và GIAO_THUC_SV1_SV2.txt.'},
 {id:'sv3_final_ui',type:'ui_tab',name:'SV3 • Kệ hàng thông minh',icon:'dashboard',order:2,disabled:false,hidden:false},
 {id:'sv3_final_group',type:'ui_group',name:'Giám sát tồn kho',tab:'sv3_final_ui',order:1,disp:false,width:'24',collapse:false,className:'sv3-final-group'},
 {id:broker,type:'mqtt-broker',name:'SV3 — '+config.broker,broker:config.broker,port:config.port,clientid:'',autoConnect:true,usetls:false,protocolVersion:'4',keepalive:'30',cleansession:true,autoUnsubscribe:true},
 {id:'sv3_final_telemetry',type:'mqtt in',z:tab,name:'ESP32 telemetry',topic:config.base_topic+'/telemetry',qos:'1',datatype:'auto',broker,nl:false,rap:true,rh:0,x:170,y:100,wires:[[fn]]},
 {id:'sv3_final_ack',type:'mqtt in',z:tab,name:'ACK thực thi',topic:config.base_topic+'/ack',qos:'1',datatype:'auto',broker,nl:false,rap:true,rh:0,x:170,y:150,wires:[[fn]]},
 {id:'sv3_final_lwt',type:'mqtt in',z:tab,name:'LWT / trạng thái thiết bị từ SV2',topic:config.base_topic+'/status',qos:'1',datatype:'auto',broker,nl:false,rap:true,rh:0,x:210,y:510,wires:[[fn]]},
 {id:'sv3_final_remote_events',type:'mqtt in',z:tab,name:'Sự kiện Telegram / Anomaly từ SV2',topic:config.base_topic+'/events',qos:'1',datatype:'auto',broker,nl:false,rap:true,rh:0,x:210,y:560,wires:[[fn]]},
 {id:'sv3_final_event_link',type:'link in',z:tab,name:'SV2 → sự kiện realtime: sv3/events',links:[],x:175,y:610,wires:[[fn]]},
 {id:'sv3_final_status',type:'status',z:tab,name:'Kết nối broker ≠ thiết bị online',scope:['sv3_final_telemetry'],x:210,y:200,wires:[['sv3_final_status_map']]},
 {id:'sv3_final_status_map',type:'change',z:tab,name:'mqtt/status',rules:[{t:'set',p:'topic',pt:'msg',to:'mqtt/status',tot:'str'}],x:480,y:200,wires:[[fn]]},
 {id:'sv3_final_tick',type:'inject',z:tab,name:'Watchdog 2 giây + khởi tạo',props:[{p:'topic',vt:'str'},{p:'payload'}],topic:'tick',payload:'',payloadType:'str',repeat:'2',crontab:'',once:true,onceDelay:'0.5',x:190,y:260,wires:[[fn]]},
 {id:fn,type:'function',z:tab,name:'SV3: kiểm tra → model → audit / command',func:engine+'\nconst result=shelfEngine(flow.get("sv3Final"),msg,'+JSON.stringify(config)+',Date.now());\nflow.set("sv3Final",result.state);\nreturn [{payload:result.model},result.commands,result.logs.map(x=>({payload:JSON.stringify(x)})),result.queries];',outputs:4,noerr:0,initialize:'',finalize:'',libs:[],x:600,y:100,wires:[['sv3_final_widget','sv3_final_debug'],['sv3_final_command'],['sv3_final_log'],['sv3_final_history_request']]},
 {id:'sv3_final_widget',type:'ui_template',z:tab,name:'SV3 — Responsive Dashboard',group:'sv3_final_group',order:1,width:'24',height:'0',format:html,storeOutMessages:true,fwdInMessages:false,resendOnRefresh:true,templateScope:'local',className:'sv3-final-card',x:990,y:80,wires:[[fn]]},
 {id:'sv3_final_command',type:'mqtt out',z:tab,name:'Lệnh đến ESP32 (không retain)',topic:'',qos:'1',retain:'false',broker,x:1000,y:150,wires:[]},
 {id:'sv3_final_log',type:'file',z:tab,name:'Audit + samples JSONL (bổ trợ, không thay DB)',filename:'sv3-application.jsonl',filenameType:'str',appendNewline:true,createDir:true,overwriteFile:'false',encoding:'utf8',x:1090,y:210,wires:[[]]},
 {id:'sv3_final_debug',type:'debug',z:tab,name:'Model SV3 (bật khi cần)',active:false,tosidebar:true,console:false,complete:'payload',targetType:'msg',x:1000,y:270,wires:[]},
 {id:'sv3_final_history_request',type:'link out',z:tab,name:'SV2 ← Yêu cầu lịch sử DB (nối SV2)',mode:'link',links:[],x:955,y:330,wires:[]},
 {id:'sv3_final_history_response',type:'link in',z:tab,name:'SV2 → sv3/history/response',links:[],x:175,y:330,wires:[[fn]]},
 {id:'sv3_final_catch',type:'catch',z:tab,name:'Lỗi file/flow',scope:null,uncaught:false,x:190,y:390,wires:[['sv3_final_errors']]},
 {id:'sv3_final_errors',type:'debug',z:tab,name:'LỖI SV3 — không bỏ qua lỗi lưu file',active:true,tosidebar:true,console:false,complete:'true',targetType:'full',x:540,y:390,wires:[]},
 {id:'sv3_final_note',type:'comment',z:tab,name:'LIVE mặc định. Demo tách riêng. Nối DB với SV2 qua 2 link node; không có DB thì lịch sử phiên + JSONL.',x:610,y:450,wires:[]}
];
const demos=[['full','Đầy80%',4,20,false],['warning','Lưu ý20%',1,5,false],['low','Sắp hết8%',.4,2,false],['empty','Hết0%',0,0,false],['anomaly','Bất thường',2,10,true]];
for(let i=0;i<demos.length;i++){
 const [id,label,w,q,anomaly]=demos[i];
 const payload={device_id:config.device_id,weight_kg:w,stock_qty:q,capacity_weight_kg:5,capacity_qty:25,
  temperature:27+i,humidity:60+i,led_state:q<4||anomaly,buzzer_state:q===0||anomaly,anomaly,control_mode:'AUTO',uptime_s:120,rssi:-55};
 flow.push({id:'sv3_demo_'+id,type:'inject',z:tab,name:'DỰ PHÒNG — '+label+' (chỉ demo)',props:[{p:'topic',vt:'str'},{p:'payload'}],topic:'backup/demo',payload:JSON.stringify(payload),payloadType:'json',repeat:'',once:false,x:1030,y:510+i*60,wires:[['sv3_demo_router']]});
}
flow.push({id:'sv3_demo_router',type:'function',z:tab,name:'Demo: chọn chế độ thử, tuyệt đối không giả telemetry live',func:'return [[{topic:"ui/mode",payload:"demo"},{topic:"demo/telemetry",payload:msg.payload}]];',outputs:1,noerr:0,x:640,y:720,wires:[[fn]]});
const ids=new Set(flow.map(n=>n.id));
if(ids.size!==flow.length)throw Error('Duplicate IDs');
for(const n of flow){
 for(const port of n.wires||[])for(const target of port)if(!ids.has(target))throw Error('Unknown wire '+target);
 if(n.type==='function')new Function('msg','flow','node',n.func);
}
fs.writeFileSync(path.join(__dirname,'SmartShelf_SV3_Final.json'),JSON.stringify(flow,null,2));
const adapter=[
 {id:'sv3_db_tab',type:'tab',label:'SV3 | ADAPTER SQLITE — tùy chọn',disabled:false,info:'Sửa database.json theo DB thật; nối2link với main flow. Node tùy chỉnh trong thư mục nodes/.'},
 {id:'sv3_db_in',type:'link in',z:'sv3_db_tab',name:'Nhận yêu cầu từ sv3_final_history_request',links:[],x:120,y:100,wires:[['sv3_db_reader']]},
 {id:'sv3_db_reader',type:'sv3-sqlite-reader',z:'sv3_db_tab',name:'Đọc Sensor_Data / Alert_Logs (read-only)',mapping:'database.json',x:430,y:100,wires:[['sv3_db_out'],['sv3_db_out']]},
 {id:'sv3_db_out',type:'link out',z:'sv3_db_tab',name:'Trả response/error đến sv3_final_history_response',mode:'link',links:[],x:790,y:100,wires:[]}
];
fs.writeFileSync(path.join(__dirname,'SQLite_Adapter_SV3.json'),JSON.stringify(adapter,null,2));
console.log('Generated '+flow.length+' nodes; valid IDs/wires/functions.');
module.exports=flow;
