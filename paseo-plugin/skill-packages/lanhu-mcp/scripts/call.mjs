import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const endpoint = 'http://127.0.0.1:18013/mcp?role=Developer&name=LanhuSkill';
const protocol = '2025-06-18';
const resolver = 'lanhu_resolve_invite_link';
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

function lanhuUrl(value){
  if(typeof value!=='string'||value.length>8192)throw Error('lanhu_invalid_url');
  const clean=value.trim().replace(/&amp;/gi,'&').replace(/(?:&#(?:x0*20|0*32|0*160);|&nbsp;|[。，；、）】>\s])+$/gi,'');
  if(!/^https:\/\/lanhuapp\.com\//i.test(clean)||/[\s\\]/.test(clean))throw Error('lanhu_invalid_url');
  const url=new URL(clean);
  if(url.origin!=='https://lanhuapp.com'||url.username||url.password)throw Error('lanhu_invalid_url');
  return url;
}

function unwrap(url){
  // Decode only known redirect envelopes, never the inner project parameters.
  for(let n=0;n<4;n++){
    const sso=url.pathname==='/sso/' && url.hash.startsWith('#/main/home?');
    const params=sso ? new URLSearchParams(url.hash.slice(url.hash.indexOf('?')+1)) : url.searchParams;
    const key=sso?'redirect_to':'share_redirect';
    if(!params.has(key)){
      if(sso || url.searchParams.get('type')==='autologout')throw Error('lanhu_login_required');
      return url;
    }
    if(params.getAll(key).length!==1)throw Error('lanhu_invalid_redirect');
    let target=params.get(key);
    if(/^https%3a%2f%2f/i.test(target)){
      try { target=decodeURIComponent(target); } catch { throw Error('lanhu_invalid_redirect'); }
    }
    url=lanhuUrl(target);
  }
  throw Error('lanhu_invalid_redirect');
}

async function resolveLink(value){
  let url=unwrap(lanhuUrl(value));
  if(/^\/link\/?$/.test(url.pathname)){
    const match=/^#\/invite\?(.+)$/.exec(url.hash);
    const query=new URLSearchParams(match?.[1]||'');
    const sid=query.get('sid');
    if(query.getAll('sid').length!==1 || !/^[a-zA-Z0-9_-]{1,256}$/.test(sid||''))throw Error('lanhu_invalid_invite');
    // Only a canonical invite can reach the service's browser. No arbitrary navigation.
    const invite_url='https://lanhuapp.com/link/#/invite?sid='+sid;
    const result=await request({name:resolver,arguments:{invite_url}});
    if(result.isError)throw Error('lanhu_resolve_failed');
    let data=result.structuredContent;
    if(!data?.resolved_url){
      try { data=JSON.parse(result.content?.find(part=>part.type==='text')?.text); }
      catch { throw Error('lanhu_resolve_failed'); }
    }
    if(!['success','partial_success'].includes(data?.status)||!data.resolved_url)throw Error('lanhu_resolve_failed');
    url=unwrap(lanhuUrl(data.resolved_url));
  }
  const fragment=url.hash.split('?');
  const params=new URLSearchParams(fragment[1]);
  if(!/^\/web\/?$/.test(url.pathname)||!/^#\/item\/project(?:\/|$)/.test(fragment[0])||
    fragment.length!==2||!params.get('pid')||url.hash.includes('#',1))throw Error('lanhu_project_link_required');
  for(const key of ['pid','tid','docId','pageId','versionId','image_id']){
    if(params.getAll(key).length>1)throw Error('lanhu_ambiguous_link');
  }
  return url.href;
}

function validate(action,input) {
  const fields=action==='resolve'?[]:tools.get(action);
  if(!fields)throw Error('lanhu_read_only');
  if(!input || typeof input.url!=='string' || input.url.length>8192 ||
    Object.keys(input).some(key=>key!=='url'&&!fields.includes(key)))throw Error('lanhu_invalid_arguments');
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
    const required=[resolver,...tools.keys()];
    if(required.some(key=>!available.has(key)))throw Error('lanhu_tools_missing');
    return {tools:required};
  }
  validate(action,input);
  const url=await resolveLink(input.url);
  if(action==='resolve')return {resolved_url:url};
  const result=await request({name:action,arguments:{...input,url}});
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
