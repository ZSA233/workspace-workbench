#!/usr/bin/env node
// Isolated protocol fixture: never calls DingTalk or any network endpoint.
import { appendFileSync,readFileSync } from 'node:fs';
const args=process.argv.slice(2),has=value=>args.includes(value),flag=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
const emit=data=>process.stdout.write(JSON.stringify(data));
const avatar='https://static.dingtalk.com/media/workbench-outbound-fixture.png';
if(has('version'))emit('dws 1.0.68');
else if(has('auth'))emit({authenticated:true,corp_id:'fixture-corp',user_id:'fixture-user'});
else if(has('get-self'))emit({result:[{orgEmployeeModel:{corpId:'fixture-corp',userId:'fixture-user',openDingTalkId:'fixture-owner'}}]});
else if(has('schema'))emit({parameters:Object.fromEntries(['file','file-path','robot-code','users','conversation-id','text','title','reply','ref-sender'].map(k=>[k,{}]))});
else if(has('+chat-members-list'))emit({bots:flag('--conversation-id')==='older'?[]:[{robotCode:'fixture-app',openBotId:'fixture-bot'}],complete:true,hasMore:false,failures:[],buckets:{bots:{complete:true}}});
else if(has('list-all-conversations'))emit({result:{conversationList:[
 {openConversationId:'older',conversationType:'group',title:'早期项目群',lastMsgCreateAt:1700000000000},
 {openConversationId:'chat-only',conversationType:'direct',title:'合成同事',lastMsgCreateAt:1700000001000},
 {openConversationId:'personal',conversationType:'direct',title:'最近联系人',peer:{userId:'fixture-peer',avatarUrl:avatar},lastMsgCreateAt:1700000002000},
 {openConversationId:'recent',conversationType:'group',title:'最近项目群',iconUrl:avatar,lastMsgCreateAt:1700000003000},
],hasMore:false}});
else if(has('+chat-search'))emit({chats:[{openConversationId:'recent',conversationType:'group',title:'最近项目群',lastMsgCreateAt:1700000003000}],complete:true,hasMore:false});
else if(has('person'))emit({result:[{title:'合成同事',meta:{name:'合成同事',userId:'fixture-colleague',openDingTalkId:'fixture-colleague-open',avatarUrl:'https://static.dingtalk.com/media/workbench-outbound-fixture-broken.png'}}],searchEvidence:{returnedCandidateCount:1}});
else if(has('conversation-info'))emit({peer:{userId:'fixture-peer'}});
else if(has('send')||has('send-by-bot')){
 const file=flag('--file-path')||flag('--file'),bytes=readFileSync(file);
 if(!bytes.length)throw Error('empty fixture file');
 if(!process.env.OUTBOUND_FIXTURE_LEDGER)throw Error('isolated fixture ledger required');
 appendFileSync(process.env.OUTBOUND_FIXTURE_LEDGER,JSON.stringify({args,bytes:bytes.length})+'\n',{mode:0o600});
 emit({data:{processQueryKey:'fixture-receipt',openMessageId:'fixture-message',fixture:true}});
}else if(has('+messages-query-send-status'))emit({sendStatus:'SUCCESS',openMessageId:'fixture-message'});
else{emit({success:false,error:{code:'fixture_unsupported'}});process.exitCode=1;}
