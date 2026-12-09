import test from 'node:test';
import assert from 'node:assert/strict';
import {canSendFiles,prepareNativeOutboundEntry} from '../client/files-outbound-selection.ts';
import {outboundEntry,outboundFileName} from '../shared/outbound.ts';
import type {FileEntry} from '../shared/files.ts';

test('explicit export selection accepts read-only files independently of mutation protection',()=>{
 const file:FileEntry={name:'报告.md',path:'.workspace-workbench/worktrees/work/报告.md',kind:'file',size:18,modifiedAt:1,version:'v1',protected:true,readOnly:true,repository:false};
 assert.equal(canSendFiles([file]),true);
 for(const entry of [{...file,kind:'directory'},{...file,kind:'link'},{...file,size:0},{...file,size:20*1024*1024+1}])assert.equal(canSendFiles([entry as FileEntry]),false);
 assert.equal(canSendFiles([]),false);assert.equal(canSendFiles(Array(21).fill(file)),false);
});
test('native selection pins the actual host/session revision without download tokens or workspace-tree lookup',async()=>{
 const target={serverId:'host',workspaceId:'native-session',path:'.workspace-workbench/worktrees/work/报告.md',revision:7};
 const calls:unknown[]=[],version='a'.repeat(64);
 let name='报告.md',serverId='host',size=18;
 const rpc=async(input:unknown)=>{calls.push(input);return {name,serverId,size,revision:version};};
 const selected=await prepareNativeOutboundEntry(target,rpc);
 assert.deepEqual(selected,{source:'native',serverId:'host',workspaceId:'native-session',path:target.path,version});
 assert.deepEqual(calls,[{action:'stat',serverId:'host',workspaceId:'native-session',path:target.path,offset:0}]);
 assert.deepEqual(outboundEntry.parse(selected),selected);
 assert.deepEqual(outboundEntry.parse({workspaceId:'main',instance:'existing',path:'old.md',version:'old-version'}),{workspaceId:'main',instance:'existing',path:'old.md',version:'old-version'});
 assert.equal(outboundFileName('C:\\work\\中文报告.md'),'中文报告.md');
 serverId='other-host';await assert.rejects(prepareNativeOutboundEntry(target,rpc),/不匹配/);
 serverId='host';name='other.md';await assert.rejects(prepareNativeOutboundEntry(target,rpc),/不匹配/);
 name='报告.md';size=0;await assert.rejects(prepareNativeOutboundEntry(target,rpc),/20 MiB/);
 assert.equal(outboundEntry.safeParse({...selected,version:'unverified'}).success,false);
});
