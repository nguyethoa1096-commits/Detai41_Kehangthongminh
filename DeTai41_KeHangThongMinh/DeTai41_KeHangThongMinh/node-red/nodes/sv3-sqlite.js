'use strict';
module.exports=function(RED){
 const fs=require('node:fs'),path=require('node:path'),{readHistory}=require('../sqlite-reader');
 function Reader(config){
  RED.nodes.createNode(this,config);const node=this;
  node.on('input',(msg,send,done)=>{
   const file=path.resolve(__dirname,'..',config.mapping||'database.json');
   try{const mapping=JSON.parse(fs.readFileSync(file,'utf8'));
    const payload=readHistory(mapping,msg.payload,path.dirname(file));
    send([{...msg,topic:'sv3/history/response',payload},null]);node.status({fill:'green',shape:'dot',text:payload.samples.length+' mẫu, '+payload.events.length+' sự kiện'});done();
   }catch(error){send([null,{...msg,topic:'sv3/history/error',payload:{request_id:msg.payload?.request_id,error:error.message}}]);node.status({fill:'yellow',shape:'ring',text:error.message.slice(0,50)});done();}
  });
 }
 RED.nodes.registerType('sv3-sqlite-reader',Reader);
};
