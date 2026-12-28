// Generic workspace capability caller. No service credentials or resource schemas.
import { readFileSync } from 'node:fs';
let url,config,pendingId;
try {
  const request = JSON.parse(process.argv[2] || readFileSync(0, 'utf8'));
  config = JSON.parse(process.env.WORKBENCH_SKILL_GATEWAY || 'null');
  if (!config) throw Error('skill_session_reopen_required');
  url = new URL(config.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp') throw Error('skill_gateway_invalid');
  const packageId=request.packageId || 'dingtalk-resources',longRead=packageId==='dingtalk-resources'&&['read','original','write','upload','write.receipt'].includes(request.action);
  const deadline=Date.now()+(longRead?180000:55000);
  const invoke=async(action,input)=>{
    const remaining=deadline-Date.now();if(remaining<=0)throw Error('skill_read_timeout');
    const response = await fetch(url, {method:'POST',headers:{...config.headers,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:'skill-call',method:'workbench/skills/call',params:{packageId,cwd:process.cwd(),action,input}}),signal:AbortSignal.timeout(Math.min(55000,remaining)),redirect:'error'});
    const result = await response.json();
    if (!response.ok || result.error) throw Error(result.error?.message || 'skill_gateway_http_'+response.status);
    return result.result?.content ? JSON.parse(result.result.content.find(item=>item.type==='text').text) : result.result;
  };
  let value=await invoke(request.action,{...(request.input||{}),...(longRead?{_workbenchReadProtocol:1}:{})});
  while(value?.ok&&value.pending){
    if(!longRead||typeof value.pending.id!=='string'||value.pending.id.length>128)throw Error('skill_read_protocol_invalid');
    pendingId=value.pending.id;
    if(Date.now()>=deadline)throw Error('skill_read_timeout');
    await new Promise(resolve=>setTimeout(resolve,1000));
    value=await invoke('read.result',{id:pendingId});
  }
  process.stdout.write(JSON.stringify(value)+'\n');
  if (value?.ok === false) process.exitCode=1;
} catch (error) { process.stderr.write(JSON.stringify({ok:false,error:error.message,nextAction:/reopen/.test(error.message)?'reopen_session':/package_update/.test(error.message)?'update_workspace_skill':'check_workspace_skill_settings'})+'\n'); process.exitCode=1; }
finally{
  if(pendingId&&url&&config)await fetch(url,{method:'POST',headers:{...config.headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:'skill-cleanup',method:'workbench/skills/call',params:{packageId:'dingtalk-resources',cwd:process.cwd(),action:'read.cancel',input:{id:pendingId}}}),signal:AbortSignal.timeout(2000),redirect:'error'}).catch(()=>{});
}
