'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const qa=process.argv.includes('--qa');
function locate(name){
 const paths=[__dirname,path.join(os.homedir(),'.node-red'),path.join(process.env.APPDATA||os.homedir(),'npm','node_modules')];
 try{return require.resolve(name+'/package.json',{paths});}catch{throw Error('Không tìm thấy '+name+'. Cài Node-RED và node-red-dashboard trước; xem HUONG_DAN.txt.');}
}
const red=path.dirname(locate('node-red')),dashboard=path.dirname(locate('node-red-dashboard'));
require('./build-flow');
const runtime=path.join(__dirname,qa?'.runtime-qa':'.runtime');fs.mkdirSync(runtime,{recursive:true});
const flow=JSON.parse(fs.readFileSync(path.join(__dirname,'SmartShelf_SV3_Final.json'),'utf8'));
const database=JSON.parse(fs.readFileSync(path.join(__dirname,'database.json'),'utf8'));
if(!qa && database.path){
 const adapter=JSON.parse(fs.readFileSync(path.join(__dirname,'SQLite_Adapter_SV3.json'),'utf8'));
 flow.find(n=>n.id==='sv3_final_history_request').links=['sv3_db_in'];
 adapter.find(n=>n.id==='sv3_db_out').links=['sv3_final_history_response'];
 flow.push(...adapter);
}
if(qa)flow.find(n=>n.type==='mqtt-broker').autoConnect=false;
flow.find(n=>n.type==='file').filename=path.join(runtime,'sv3-application.jsonl');
const flowPath=path.join(runtime,'flows.json');
if(fs.existsSync(flowPath))fs.copyFileSync(flowPath,path.join(runtime,'flows.previous.json'));
fs.writeFileSync(flowPath,JSON.stringify(flow,null,2));
fs.writeFileSync(path.join(runtime,'settings.js'),'module.exports='+JSON.stringify({uiHost:'127.0.0.1',uiPort:1881,
 nodesDir:[dashboard,path.join(__dirname,'nodes')],flowFile:'flows.json',contextStorage:{default:{module:'memory'}},
 ui:{path:'ui'},logging:{console:{level:'info',metrics:false,audit:false}}},null,2));
console.log('SV3 riêng biệt — http://127.0.0.1:1881/ui — Ctrl+C để dừng. '+(qa?'QA: không kết nối broker.':''));
const child=spawn(process.execPath,[path.join(red,'red.js'),'--userDir',runtime,'--settings',path.join(runtime,'settings.js')],{cwd:runtime,stdio:'inherit',windowsHide:true});
process.on('SIGINT',()=>child.kill('SIGINT'));
process.on('SIGTERM',()=>child.kill('SIGTERM'));
child.on('exit',code=>process.exit(code||0));
