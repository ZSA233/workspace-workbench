import test from 'node:test';
import assert from 'node:assert/strict';
import {forwardedMessage,quotedMessage} from './helpers/forwarded-message.ts';
import {archiveFixture} from './helpers/archive-service.ts';
import {deriveMessageContent,flattenForwarded,selectedMessageContent,messagePartKeys} from '../shared/extensions/project-communications/message-parts.ts';
import {prepareTopicContent} from '../shared/extensions/project-communications/topic-content.ts';
import {basketContentEntries,basketSelections,changeMessage,editSelectedMessage,removeSelectedMessage,selectTopic} from '../client/topic-selection.ts';
import {enrichMessageContent,quoteAssets} from '../server/archive-message-content.ts';

const fixture=()=>{const topic=archiveFixture().topics[0],message=forwardedMessage(topic.messages[0]);return {topic:{...topic,messages:[message]},message};};
test('forwarded originals retain each author, time, caption and registered resource owner without the flattened digest',()=>{
  const {message}=fixture(),content=deriveMessageContent(message);
  assert.equal(content.body,'');assert.equal(content.incomplete,false);
  assert.deepEqual(content.forwarded.map(part=>[part.sender,part.assetIds]),[['吴亦彤',[]],['吴亦彤',['forward-image-1']],['王远',['forward-image-2']]]);
  assert.equal(content.forwarded[1].text,'VIP 等级逐级拆分。');assert.equal(content.forwarded[1].createdAt,Date.parse('2026-12-03T10:13:00Z'));
  message.resourcePresentation={forwarded:[]};assert.equal(deriveMessageContent(message).forwarded.length,3,'an empty metadata projection must not hide the actual child tree');
  message.assets[1].resourceConversationId='wrong-owner';
  const guarded=deriveMessageContent(message);assert.equal(guarded.incomplete,true);assert.deepEqual(guarded.forwarded[2].assetIds,[]);
  assert.equal(JSON.stringify(guarded).includes('download'),false);assert.equal(JSON.stringify(guarded).includes('mediaId='),false);
});
test('nested forward limits and malformed children keep available originals and explicitly mark incomplete coverage',()=>{
  const {message}=fixture(),raw=message.raw as {forwarded:any[]};
  raw.forwarded[0].forwarded=[{...raw.forwarded[2],sender:'内层作者'}];
  assert.equal(flattenForwarded(deriveMessageContent(message).forwarded).length,4);
  raw.forwarded.push(null);assert.equal(deriveMessageContent(message).incomplete,true);
  raw.forwarded=Array.from({length:220},(_,index)=>({...raw.forwarded[1],messageId:String(index),resourceRefs:[]}));
  const bounded=deriveMessageContent(message);assert.equal(bounded.forwarded.length,200);assert.equal(bounded.incomplete,true);
  let child={...raw.forwarded[0]};for(let index=0;index<12;index++)child={...raw.forwarded[0],forwarded:[child]};raw.forwarded=[child];
  assert.equal(flattenForwarded(deriveMessageContent(message).forwarded).length,8);assert.equal(deriveMessageContent(message).incomplete,true);
  message.raw=undefined;const sparse=deriveMessageContent(message);assert.equal(sparse.incomplete,true);assert.ok(sparse.body.includes('[消息]'));
});
test('package and individual selection freeze explicit forward parts; another asset-only occurrence never widens the text',()=>{
  const {topic,message}=fixture();let basket=changeMessage({},topic,message,undefined,'forwarded:1');
  let request=basketSelections(basket)[0];assert.deepEqual(request.messages[0].parts,['forwarded:1']);assert.deepEqual(request.assets.map(item=>item.id),['forward-image-1']);
  const entries=basketContentEntries(basket),selected=prepareTopicContent([...entries,{topicId:'second',message,includeText:false,assetIds:['forward-image-2']}]);
  assert.ok(selected.text.includes('VIP 等级'));assert.equal(selected.text.includes('用户权限管理'),false);assert.equal(selected.text.includes('BD 层级'),false);
  basket=changeMessage(basket,topic,message);request=basketSelections(basket)[0];assert.equal(request.messages[0].parts?.length,3);assert.equal(request.assets.length,2);
  basket=changeMessage(basket,topic,message,undefined,'forwarded:2');
  assert.equal(prepareTopicContent(basketContentEntries(basket)).text.includes('BD 层级'),false);assert.equal(basketSelections(basket)[0].assets.length,1);
  basket=removeSelectedMessage(basket,topic.id,message.id);assert.equal(basketSelections(basket)[0].messages.length,0);
  assert.equal(prepareTopicContent(basketContentEntries(basket)).text.includes('VIP 等级'),false);
});
test('a selected immutable forward does not acquire new children or captions after a refresh',()=>{
  const {topic,message}=fixture();message.materialId='copy-v1';
  let basket=changeMessage({},topic,message,undefined,'forwarded:1');
  const later=structuredClone(message);later.materialId='copy-v2';later.version='forwarded-v2';(later.raw as any).forwarded[1].text='new content not selected';
  (later.raw as any).forwarded.push({...((later.raw as any).forwarded[0]),messageId:'late-child',text:'late content not selected'});
  basket=changeMessage(basket,topic,later);
  const request=basketSelections(basket)[0];assert.equal(request.messages[0].materialId,'copy-v1');assert.equal(request.messages[0].parts?.length,3);
  assert.equal(prepareTopicContent(basketContentEntries(basket)).text.includes('not selected'),false);
});
test('deselecting every forwarded child clears the package; a user-added note remains explicitly editable and removable',()=>{
  const {topic,message}=fixture();let basket=changeMessage({},topic,message);
  for(const key of ['forwarded:0','forwarded:1','forwarded:2'])basket=changeMessage(basket,topic,message,undefined,key);
  assert.deepEqual(basket,{});
  basket=editSelectedMessage(changeMessage({},topic,message,undefined,'forwarded:1'),message,'只处理本次选中的权限项。');
  assert.ok(prepareTopicContent(basketContentEntries(basket)).text.includes('只处理本次选中的权限项。'));
  basket=changeMessage(basket,topic,message);basket=changeMessage(basket,topic,message);
  assert.deepEqual(basket,{});
});
test('quoted captured text and image can follow a reply or be independently removed without pulling in a later target',()=>{
  const {topic}=fixture(),reply=quotedMessage(topic.messages[0]);reply.assets=quoteAssets(reply);
  let basket=changeMessage({},topic,reply),result=prepareTopicContent(basketContentEntries(basket));
  assert.ok(result.text.includes('引用 · 吴亦彤'));assert.ok(result.text.includes('请按 VIP 等级分别配置。'));assert.ok(result.text.includes('王远'));
  assert.deepEqual(basketSelections(basket)[0].assets.map(asset=>asset.id),['quote-image']);
  basket=changeMessage(basket,topic,reply,undefined,'quote');result=prepareTopicContent(basketContentEntries(basket));
  assert.equal(result.text.includes('请按 VIP'),false);assert.ok(result.text.includes('收到'));assert.deepEqual(basketSelections(basket)[0].assets,[]);
  (reply.replyPreview as any).sourceAccountId='another-account';assert.deepEqual(quoteAssets(reply),[]);
  assert.equal(deriveMessageContent(reply).quote?.state,'unavailable');
});
test('forward and quote identity conversion includes original authors and retains a bounded quotation marker',()=>{
  const {topic,message}=fixture();const reply=quotedMessage(message);reply.assets=quoteAssets(reply);(reply.replyPreview as any).textTruncated=true;
  const basket=selectTopic({}, {...topic,messages:[message,reply]});
  const result=prepareTopicContent(basketContentEntries(basket),{identity:'alias',layout:'text'});
  for(const name of ['吴亦彤','王远','转发者'])assert.equal(result.text.includes(name),false,name);
  assert.ok(result.text.includes('WYT'));assert.ok(result.text.includes('WY'));assert.ok(result.text.includes('（节选）'));
  assert.ok(result.text.includes('转发聊天记录'));assert.equal(result.text.includes('forward-group'),false);
});
test('a sparse topic resolves only its exact version; historical projections cannot be replaced by newer or cross-account content',async()=>{
  const {message}=fixture(),sparse={...message,raw:undefined},latest={...message,version:'new',text:'new edit'};
  const requests:string[]=[];
  const load=async<T>(path:string):Promise<T>=>{requests.push(path);return (path.endsWith('/versions')?{items:[{revisionId:'old',version:message.version}]}:
    path.endsWith('/versions/old')?{message:{...message,raw:undefined,resourcePresentation:message.raw}}:latest) as T;};
  const recovered=await enrichMessageContent(sparse,load);assert.equal(recovered.text,sparse.text);assert.equal(deriveMessageContent(recovered).forwarded.length,3);
  assert.equal(requests.length,3);
  const denied=await enrichMessageContent(sparse,async<T>(path:string)=>path.endsWith('/versions')?{items:[]} as T:{...message,sourceAccountId:'foreign'} as T);
  assert.equal(deriveMessageContent(denied).forwarded.length,0);assert.equal(deriveMessageContent(denied).incomplete,true);
  assert.ok(messagePartKeys(recovered).includes('forwarded:2'));
});
