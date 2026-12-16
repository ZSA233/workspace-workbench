import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const endpoint = 'http://127.0.0.1:18013/mcp?role=Developer&name=LanhuSkill';
const protocol = '2025-06-18';
const tools = new Map([
  ['lanhu_list_product_documents', []],
  ['lanhu_get_pages', []],
  ['lanhu_get_designs', []],
  ['lanhu_get_ai_analyze_page_result', ['page_names','mode','analysis_mode']],
  ['lanhu_get_ai_analyze_design_result', ['design_names']],
  ['lanhu_get_design_slices', ['design_name','include_metadata']],
]);

// Connect to loopback only, even with Node environment proxy support enabled.
// A request gets a new direct socket and never follows a redirect.
function send(method,headers,signal,body){
  return new Promise((resolve,reject)=>{
    const req=httpRequest(endpoint,{method,headers,signal,agent:false},resolve);
    req.on('error',reject);
    req.end(body);
  });
}

// FastMCP closes each POST stream after its reply. Skip progress events.
async function reply(response,id) {
  const chunks=[];
  let bytes=0;
  for await(const part of response){
    bytes+=part.length;
    if(bytes>32*1024*1024) throw Error('lanhu_response_too_large');
    chunks.push(Buffer.from(part));
  }
  const body=Buffer.concat(chunks).toString('utf8');
  const messages=response.headers['content-type']?.startsWith('text/event-stream')
    ? body.split(/\r?\n\r?\n/).map(event=>event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5)).join('\n')).filter(Boolean)
    : [body];
  for(const message of messages){
    let rpc;
    try { rpc=JSON.parse(message); } catch { throw Error('lanhu_invalid_response'); }
    if(rpc?.id!==id) continue;
    if(rpc.jsonrpc!=='2.0'||!rpc.result||rpc.error) throw Error('lanhu_rpc_failed');
    return rpc.result;
  }
  throw Error('lanhu_missing_response');
}

async function request(call){
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
  const deadline=AbortSignal.timeout(call?600000:6000);
  const post=async(method,params,id)=>{
    const response=await send('POST',headers,deadline,JSON.stringify({jsonrpc:'2.0',method,params,id}));
    if(response.statusCode<200 || response.statusCode>=300){
      response.destroy();
      throw Error('lanhu_http_'+response.statusCode);
    }
    if(method==='initialize'){
      const session=response.headers['mcp-session-id'];
      if(session)headers['Mcp-Session-Id']=session;
    }
    if(id===undefined){response.destroy();return;}
    return reply(response,id);
  };
  try {
    const init=await post('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'lanhu-skill',version:'1'}},1);
    if(init.protocolVersion!==protocol||!init.capabilities?.tools)throw Error('lanhu_protocol_unsupported');
    headers['MCP-Protocol-Version']=protocol;
    await post('notifications/initialized',{});
    return await post(call?'tools/call':'tools/list',call||{},2);
  } catch(error) {
    if(deadline.aborted)throw Error('lanhu_timeout');
    throw error;
  } finally {
    if(headers['Mcp-Session-Id'])await send('DELETE',headers,AbortSignal.timeout(1500))
      .then(response=>response.destroy()).catch(()=>{});
  }
}

function validate(action,input) {
  const fields=tools.get(action);
  if(!fields)throw Error('lanhu_read_only');
  if(!input || typeof input.url!=='string' || input.url.length>8192 ||
    Object.keys(input).some(key=>key!=='url'&&!fields.includes(key)))throw Error('lanhu_invalid_arguments');
  const url=new URL(input.url);
  if(url.origin!=='https://lanhuapp.com'||url.username||url.password)throw Error('lanhu_invalid_url');
  for(const key of ['page_names','design_names']){
    if(fields.includes(key)&&(!Array.isArray(input[key])||!input[key].length||
      input[key].some(name=>typeof name!=='string'||!name.trim())))throw Error('lanhu_invalid_names');
  }
  if(input.mode!==undefined && !['text_only','full'].includes(input.mode))throw Error('lanhu_invalid_arguments');
  if(input.analysis_mode!==undefined && !['developer','tester','explorer'].includes(input.analysis_mode))throw Error('lanhu_invalid_arguments');
  if(input.include_metadata!==undefined && typeof input.include_metadata!=='boolean')throw Error('lanhu_invalid_arguments');
  if(fields.includes('design_name') && (typeof input.design_name!=='string'||!input.design_name.trim()))throw Error('lanhu_invalid_name');
}

async function main(){
  const {action,input}=JSON.parse(process.argv[2] || readFileSync(0,'utf8'));
  if(action==='check'||action==='capabilities'){
    const result=await request();
    const available=new Set(result.tools.map(tool=>tool.name));
    if([...tools.keys()].some(key=>!available.has(key)))throw Error('lanhu_tools_missing');
    return {tools:[...tools.keys()]};
  }
  validate(action,input);
  const result=await request({name:action,arguments:input});
  if(result.isError||!result.content?.length)throw Error('lanhu_tool_failed');
  let directory;
  return result.content.map((item,index)=>{
    if(item.type==='text'){
      let data;
      try { data=JSON.parse(item.text); } catch { return item.text; }
      // Drop server-provided workflow suggestions. User scope comes from the calling Agent.
      if(data && typeof data==='object'){
        delete data.__AI_INSTRUCTION__;
        delete data.ai_suggestion;
      }
      return data;
    }
    if(item.type!=='image')throw Error('lanhu_unsupported_content');
    directory??=mkdtempSync(join(tmpdir(),'lanhu-'));
    const ext=new Map([['image/png','png'],['image/jpeg','jpg'],['image/webp','webp']]).get(item.mimeType)||'bin';
    const path=join(directory,index+'.'+ext);
    writeFileSync(path,Buffer.from(item.data,'base64'),{mode:0o600,flag:'wx'});
    return {path,mimeType:item.mimeType};
  });
}
try { console.log(JSON.stringify(await main())); }
catch(error){
  console.error(JSON.stringify({error:error.message?.startsWith('lanhu_')?error.message:
    ['TimeoutError','AbortError'].includes(error.name)?'lanhu_timeout':error instanceof SyntaxError || error.code==='ERR_INVALID_URL'?'lanhu_invalid_arguments':'lanhu_service_unavailable'}));
  process.exitCode=1;
}
