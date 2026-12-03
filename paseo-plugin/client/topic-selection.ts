import type { ArchiveAsset, ArchiveMessage, ArchiveTopicDetail, SelectedTopic, TopicSelection } from '../shared/extensions/project-communications/topics.ts';
import {assetIsMessageAttachment} from '../shared/extensions/project-communications/topics.ts';
import { selectableArchiveArtifact } from '../shared/artifact-limits.ts';
import {topicMessageKey,type TopicContentEntry} from '../shared/extensions/project-communications/topic-content.ts';
import type { RequirementBasket } from '../shared/extensions/project-communications/requirements.ts';
import type { IssueBasket } from './issue-selection';
export type TopicBasket = Record<string, SelectedTopic>;
export function selectTopic(basket: TopicBasket, topic: ArchiveTopicDetail): TopicBasket {
  if (basket[topic.id]) { const next = { ...basket }; delete next[topic.id]; return next; }
  return { ...basket, [topic.id]: { topic, messages: uniqueMessages(topic.messages), assetIds: topic.messages.flatMap(message => message.assets.filter(asset => assetIsMessageAttachment(asset) && asset.state === 'ready' && selectableArchiveArtifact(asset.mimeType || '', asset.size)).map(asset => asset.id)), includeAnalysis: false, contexts: {} } };
}
export function changeMessage(basket: TopicBasket, topic: ArchiveTopicDetail, message: ArchiveMessage, contextOf?: string): TopicBasket {
  const current = basket[topic.id] || { topic, messages: [], assetIds: [], includeAnalysis: false, contexts: {} };
  const selected = current.messages.some(item => item.id === message.id);
  const assetMessages=Object.fromEntries(selectedAssets(current).map(item=>[item.asset.id,item.message]));
  if(!selected)for(const asset of message.assets)if(!current.assetIds.includes(asset.id))assetMessages[asset.id]=message;
  const editedTexts={...current.editedTexts};if(selected)delete editedTexts[message.id];
  return compact({ ...basket, [topic.id]: { ...current, messages: selected ? current.messages.filter(item => item.id !== message.id) : uniqueMessages([...current.messages, message]),
    editedTexts,assetMessages,
    assetIds: selected ? current.assetIds : [...new Set([...current.assetIds, ...message.assets.filter(asset => assetIsMessageAttachment(asset) && asset.state === 'ready' && selectableArchiveArtifact(asset.mimeType || '', asset.size)).map(asset => asset.id)])],
    contexts: contextOf ? { ...current.contexts, [message.id]: contextOf } : current.contexts,
    topic: { ...current.topic, messages: uniqueMessages([...current.topic.messages, message]) } } });
}
export function changeAsset(basket: TopicBasket, topic: ArchiveTopicDetail, message: ArchiveMessage, asset: ArchiveAsset, contextOf?: string): TopicBasket {
  if (asset.state !== 'ready' || !selectableArchiveArtifact(asset.mimeType || '', asset.size)) return basket;
  const current = basket[topic.id] || { topic, messages: [], assetIds: [], includeAnalysis: false, contexts: {} };
  if(!assetIsMessageAttachment(asset)&&!current.assetIds.includes(asset.id))return basket;
  const assetMessages=Object.fromEntries(selectedAssets(current).map(item=>[item.asset.id,item.message]));
  if(current.assetIds.includes(asset.id))delete assetMessages[asset.id];else assetMessages[asset.id]=message;
  return compact({ ...basket, [topic.id]: { ...current,
    assetMessages,
    assetIds: current.assetIds.includes(asset.id) ? current.assetIds.filter(id => id !== asset.id) : [...current.assetIds, asset.id],
    contexts: contextOf ? { ...current.contexts, [message.id]: contextOf } : current.contexts,
    topic: { ...current.topic, messages: uniqueMessages([...current.topic.messages, message]) } } });
}
export function compact(basket: TopicBasket): TopicBasket {
  return Object.fromEntries(Object.entries(basket).filter(([, item]) => item.messages.length || item.assetIds.length || item.includeAnalysis));
}
export function uniqueMessages(messages: ArchiveMessage[]) {
  return [...new Map(messages.map(message => [message.id, message])).values()].sort((a,b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
export function selectedAssets(item: SelectedTopic) {
  return item.assetIds.flatMap(id=>{
    const message=item.assetMessages?.[id]||item.topic.messages.find(value=>value.assets.some(asset=>asset.id===id));
    const asset=message?.assets.find(value=>value.id===id);
    return message&&asset?[{message,asset}]:[];
  }).sort((a,b)=>a.message.createdAt-b.message.createdAt||a.message.id.localeCompare(b.message.id)||a.message.assets.indexOf(a.asset)-b.message.assets.indexOf(b.asset));
}
export function basketCounts(basket: TopicBasket) {
  const items = Object.values(basket);
  return { topics: items.length, messages: new Set(items.flatMap(item => item.messages.map(message => message.id))).size,
    assets: new Set(items.flatMap(item => item.assetIds)).size };
}

export function materialCounts(basket: TopicBasket, issues: IssueBasket, requirements: RequirementBasket = {}) {
  const topics = basketCounts(basket), selected = Object.values(issues), requested = Object.values(requirements);
  return { topics: topics.topics, issues: selected.length, requirements: requested.length, records: topics.topics + selected.length + requested.length,
    messages: topics.messages + selected.reduce((count, item) => count + Number(item.selection.body) + item.selection.comments.length, 0) + requested.filter(item => item.selection.body).length,
    assets: topics.assets + selected.reduce((count, item) => count + item.selection.attachments.length, 0) + requested.reduce((count, item) => count + item.selection.assets.length, 0) };
}

export function materialLimitExceeded(counts: ReturnType<typeof materialCounts>) {
  return counts.records > 20 || counts.messages > 100 || counts.assets > 20;
}
export function basketSelections(basket: TopicBasket): TopicSelection[] {
  return Object.values(basket).map(item => ({
    topicId: item.topic.id, revision: item.topic.revision, inputRevision: item.topic.inputRevision,
    source:{sourceId:item.topic.sourceId,channelId:item.topic.channelId},title:item.topic.title,
    messages: item.messages.map(message => ({ id: message.id, version: message.version, ...(message.materialId?{materialId:message.materialId}:{}), ...(item.contexts[message.id] ? { contextOf: item.contexts[message.id] } : {}),
      ...(item.editedTexts?.[message.id]===undefined?{}:{editedText:item.editedTexts[message.id]}) })),
    assets: selectedAssets(item).map(({ message, asset }) => ({ id: asset.id, messageId: message.id, messageVersion: message.version, ...(message.materialId?{materialId:message.materialId}:{}), ...(item.contexts[message.id] ? { contextOf: item.contexts[message.id] } : {}) })),
    includeAnalysis: item.includeAnalysis,
    ...(item.includeAnalysis ? {analysisText:item.analysisText ?? (item.topic.lastAnswer || item.topic.summary || '')} : {}),
  }));
}
export function editSelectedMessage(basket:TopicBasket,message:ArchiveMessage,text:string|undefined):TopicBasket{
  return Object.fromEntries(Object.entries(basket).map(([id,selected])=>{
    const hasText=selected.messages.some(item=>topicMessageKey(item)===topicMessageKey(message));
    if(!hasText&&!selectedAssets(selected).some(item=>topicMessageKey(item.message)===topicMessageKey(message)))return [id,selected];
    const editedTexts={...selected.editedTexts};if(text===undefined)delete editedTexts[message.id];else editedTexts[message.id]=text;
    return [id,{...selected,editedTexts,messages:hasText||text===undefined?selected.messages:uniqueMessages([...selected.messages,message])}];
  }));
}
export function basketContentEntries(basket:TopicBasket):TopicContentEntry[]{
  return Object.values(basket).flatMap(selected=>{
    const assets=selectedAssets(selected),messages=uniqueMessages([...assets.map(item=>item.message),...selected.messages]);
    return messages.map(message=>{
      const originals=assets.filter(item=>item.message.id===message.id);
      return {topicId:selected.topic.id,message:{...message,assets:originals.map(item=>({...item.asset,materialId:item.message.materialId}))},
        includeText:selected.messages.some(item=>item.id===message.id),editedText:selected.editedTexts?.[message.id],assetIds:originals.map(item=>item.asset.id)};
    });
  });
}
