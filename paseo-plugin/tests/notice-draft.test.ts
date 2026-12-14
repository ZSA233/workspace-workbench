import test from 'node:test';
import assert from 'node:assert/strict';
import {noticeBody,previewNoticeDraft} from '../client/extensions/project-communications/notice-draft.ts';

const template='本次处理进度\n#R1 提现记录 · 待测试';
function fixture(){
  const calls:(string|undefined)[]=[];
  return {calls,preview:async(text?:string)=>{
    calls.push(text);
    return {previewId:'p'+calls.length,sha256:'a'.repeat(64),channelId:'test',expiresAt:Date.now()+60000,
      text:text?.startsWith('@')?'答复：\n\n'+text:text??template};
  }};
}
test('a blank supplement preserves the exact default preview without an extra request',async()=>{
  const {calls,preview}=fixture();
  const result=await previewNoticeDraft(undefined,' \n ',preview);
  assert.deepEqual(calls,[undefined]);assert.equal(result.preview.text,template);
});
test('an optional note follows the latest template once and can be cleared',async()=>{
  const {calls,preview}=fixture();
  const initial=await previewNoticeDraft(undefined,' 请测试。\n第二行 ',preview);
  assert.deepEqual(calls,[undefined,template+'\n\n请测试。\n第二行']);
  assert.equal(initial.text,template);assert.equal(initial.preview.previewId,'p2');
  const revised=await previewNoticeDraft(undefined,'改成这句',preview);
  assert.equal(revised.preview.text,template+'\n\n改成这句');
  assert.equal((await previewNoticeDraft(undefined,'',preview)).preview.text,template);
});
test('group-specific edits and the shared note stay separate, including service normalization',async()=>{
  const {calls,preview}=fixture();
  const edited=await previewNoticeDraft('@某人 请核对','补充',preview);
  assert.equal(edited.text,'答复：\n\n@某人 请核对');
  assert.equal(edited.preview.text,noticeBody(edited.text,'补充'));
  assert.equal(calls.length,1);
  await assert.rejects(previewNoticeDraft('汇总','补充',()=>preview('意外变化')),/preview_changed/);
});
test('the UTF-8 budget includes the template and separator',async()=>{
  const {calls,preview}=fixture();
  await previewNoticeDraft('a','中'.repeat(3999),preview);
  await assert.rejects(previewNoticeDraft('ab','中'.repeat(3999),preview),/too_long/);
  assert.equal(calls.length,1);
});
