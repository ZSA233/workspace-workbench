import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveFixture } from './helpers/archive-service.ts';
import { basketContentEntries, basketCounts, basketSelections, changeAsset, changeMessage, editSelectedMessage,selectedAssets,selectTopic } from '../client/topic-selection.ts';

test('late messages and originals never expand an already selected topic', () => {
  const { topics } = archiveFixture(), topic = topics[0];
  const basket = selectTopic({}, topic);
  const changed = structuredClone(topic);
  changed.messages.push({ ...topic.messages[0], id: 'late-message', assets: [{ id: 'late-image', state: 'ready', name: 'new.png', mimeType: 'image/png' }] });
  assert.deepEqual(basketCounts(basket), { topics: 1, messages: 2, assets: 2 });
  assert.equal(basketSelections(basket)[0].messages.some(message => message.id === 'late-message'), false);
  assert.equal(basketSelections(basket)[0].includeAnalysis, false);
});
test('selected analysis is frozen alongside messages and is excluded when unchecked', () => {
  const topic = archiveFixture().topics[0];
  const selected = { ...selectTopic({}, topic)[topic.id], includeAnalysis: true };
  const basket = { [topic.id]: selected };
  const request = basketSelections(basket)[0];
  assert.equal(request.analysisText, topic.lastAnswer);
  const updated = { ...topic, lastAnswer: 'a newer analysis not selected' };
  const explicit = { [topic.id]: { ...selected, topic: updated, analysisText: request.analysisText } };
  assert.equal(basketSelections(explicit)[0].analysisText, request.analysisText);
  assert.equal(basketSelections({ [topic.id]: { ...selected, includeAnalysis: false } })[0].analysisText, undefined);
});
test('selecting another attachment after a message edit preserves each approved text and image copy',()=>{
  const topic=archiveFixture().topics[0],message={...topic.messages[0],materialId:'first-copy'};
  let basket=changeMessage({},topic,message);
  const later={...message,materialId:'later-copy',version:'new-version',text:'new text not approved',
    assets:[...message.assets,{id:'second-image',state:'ready',name:'new.png',mimeType:'image/png'}]};
  basket=changeAsset(basket,topic,later,later.assets[1]);
  const chosen=basketSelections(basket)[0];
  assert.equal(chosen.messages[0].materialId,'first-copy');
  assert.deepEqual(chosen.assets.map(item=>item.materialId),['first-copy','later-copy']);
  assert.deepEqual(selectedAssets(basket[topic.id]).map(item=>item.message.materialId),['first-copy','later-copy']);
  const row=basketContentEntries(basket)[0];
  assert.equal(row.message.text,message.text);assert.equal(row.message.materialId,'first-copy');
  assert.deepEqual(row.message.assets.map(item=>item.materialId),['first-copy','later-copy']);
});
test('message and original-image selection are independent and context keeps its anchor', () => {
  const { topics, context } = archiveFixture(), topic = topics[0];
  let basket = selectTopic({}, topic);
  basket = changeMessage(basket, topic, topic.messages[0]);
  assert.deepEqual(basketCounts(basket), { topics: 1, messages: 1, assets: 2 });
  basket = changeAsset(basket, topic, topic.messages[0], topic.messages[0].assets[0]);
  basket = changeMessage(basket, topic, context, topic.messages[0].id);
  assert.equal(basketSelections(basket)[0].messages.find(message => message.id === context.id)?.contextOf, topic.messages[0].id);
  assert.deepEqual(basketCounts(basket), { topics: 1, messages: 2, assets: 1 });
});
test('unfamiliar formats remain selectable while pending and oversized attachments stay unselected', () => {
  const { topics } = archiveFixture(), topic = structuredClone(topics[1]);
  topic.messages[0].assets.push({ id: 'zip', state: 'ready', name: 'bundle.zip', mimeType: 'application/zip' },
    { id: 'large', state: 'ready', name: 'huge.png', mimeType: 'image/png', size: 10 * 1024 * 1024 });
  const basket = selectTopic({}, topic);
  assert.equal(basketCounts(basket).assets, 1);
  assert.deepEqual(basketSelections(basket)[0].assets.map(asset=>asset.id),['zip']);
  for (const asset of topic.messages[0].assets.filter(asset=>asset.id!=='zip')) assert.equal(changeAsset(basket, topic, topic.messages[0], asset), basket);
});

test('reselecting original messages preserves source chronology', () => {
  const {topics} = archiveFixture(), topic = structuredClone(topics[0]);
  topic.messages.reverse();
  let basket = selectTopic({}, topic);
  basket = changeMessage(basket, topic, topic.messages[1]);
  basket = changeMessage(basket, topic, topic.messages[1]);
  assert.deepEqual(basketSelections(basket)[0].messages.map(message => message.id), ['message-1','message-2']);
});

test('editing a selection preserves originals, survives unrelated updates and clears on explicit deselection',()=>{
  const {topics}=archiveFixture(),topic=topics[0],message=topic.messages[0],original=message.text;
  let basket=editSelectedMessage(selectTopic({},topic),message,'修正后的文字');
  assert.equal(message.text,original);assert.equal(basketSelections(basket)[0].messages[0].editedText,'修正后的文字');
  basket=changeAsset(basket,topic,message,message.assets[0]);
  assert.equal(basketSelections(basket)[0].messages[0].editedText,'修正后的文字');
  basket=changeMessage(basket,topic,message);basket=changeMessage(basket,topic,message);
  assert.equal(basketSelections(basket)[0].messages.find(item=>item.id===message.id)?.editedText,undefined);
});


test('ready supported videos can be selected with their original message and retain independent selection',()=>{
  const {topics}=archiveFixture(),topic=topics[0],message=topic.messages[0];
  message.assets=[{id:'clip',state:'ready',name:'视频.mp4',mimeType:'video/mp4',kind:'video',size:1024}];
  let basket=changeMessage({},topic,message);
  assert.deepEqual(basketCounts(basket),{topics:1,messages:1,assets:1});
  basket=changeMessage(basket,topic,message);
  assert.deepEqual(basketCounts(basket),{topics:1,messages:0,assets:1});
  assert.deepEqual(basketCounts(changeAsset(basket,topic,message,message.assets[0])),{topics:0,messages:0,assets:0});
});

test('choosing a reply or topic does not add its quoted resources as new message attachments',()=>{
  const topic=structuredClone(archiveFixture().topics[0]),message=topic.messages[0];
  message.assets.push({id:'quoted-image',name:'引用的图片.png',mimeType:'image/png',state:'ready',role:'quote'});
  assert.deepEqual(basketSelections(changeMessage({},topic,message))[0].assets.map(asset=>asset.id),['image-1']);
  assert.deepEqual(basketSelections(selectTopic({},topic))[0].assets.map(asset=>asset.id),['image-1','image-2']);
  const basket=changeMessage({},topic,message);
  assert.equal(changeAsset(basket,topic,message,message.assets[1]),basket);
  // A pre-existing explicit choice remains readable and can still be removed.
  const legacy={...basket,[topic.id]:{...basket[topic.id],assetIds:['image-1','quoted-image']}};
  assert.deepEqual(basketSelections(legacy)[0].assets.map(asset=>asset.id),['image-1','quoted-image']);
  assert.deepEqual(basketSelections(changeAsset(legacy,topic,message,message.assets[1]))[0].assets.map(asset=>asset.id),['image-1']);
});
