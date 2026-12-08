// Generic workspace capability caller. No service credentials or resource schemas.
import { readFileSync } from 'node:fs';
let request;
try {
  request = JSON.parse(process.argv[2] || readFileSync(0, 'utf8'));
  const config = JSON.parse(process.env.WORKBENCH_SKILL_GATEWAY || 'null');
  if (!config) throw Error('skill_session_reopen_required');
  const url = new URL(config.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp') throw Error('skill_gateway_invalid');
  const response = await fetch(url, {method:'POST',headers:{...config.headers,'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:'skill-call',method:'workbench/skills/call',params:{packageId:request.packageId || 'dingtalk-resources',cwd:process.cwd(),action:request.action,input:request.input || {}}}),signal:AbortSignal.timeout(55000),redirect:'error'});
  const result = await response.json();
  if (!response.ok || result.error) throw Error(result.error?.message || 'skill_gateway_http_'+response.status);
  const value = result.result?.content ? JSON.parse(result.result.content.find(item=>item.type==='text').text) : result.result;
  process.stdout.write(JSON.stringify(value)+'\n');
  if (value?.ok === false) process.exitCode=1;
} catch (error) { process.stderr.write(JSON.stringify({ok:false,error:error.message,nextAction:/reopen/.test(error.message)?'reopen_session':'check_workspace_skill_settings'})+'\n'); process.exitCode=1; }
