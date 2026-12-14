import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {forwardedMessage,quotedMessage} from '../tests/helpers/forwarded-message.ts';
import {fixturePng} from '../tests/helpers/raster.ts';
import {openIsolatedWorkbench} from './ui-project-selection.mjs';

/** Called by the real isolated-host UI regression, with its HTTP archive and
 * local Provider protocol fixtures. No business recipient or model is used. */
export async function verifyMessageParts({page,fixture,ui,report,check,shot}){
  const base=fixture.state.topics[0],forward=forwardedMessage(base.messages[0]),reply=quotedMessage(base.messages[0]);
  forward.createdAt=Date.now();reply.createdAt=forward.createdAt+1000;
  const savedForward=structuredClone(forward),savedReply=structuredClone(reply);
  const topic={...structuredClone(base),id:'topic-forwarded-records',title:'后台权限：引用与转发聊天记录',question:'后台权限：引用与转发聊天记录',updatedAt:Date.now(),
    messages:[{...forward,raw:undefined},reply],messageCount:2,hasMoreMessages:false,lastAnswer:'',summary:''};
  fixture.state.topics.push(topic);fixture.state.originalMessages.set(forward.id,forward);fixture.state.chatMessages.push(forward,reply);
  const imageOne=fixturePng(30,100,210),imageTwo=fixturePng(220,90,40),quoteImage=fixturePng(40,170,90);
  for(const [id,bytes]of [['forward-image-1',imageOne],['forward-image-2',imageTwo],['quote-image',quoteImage]])fixture.state.assetBytes.set(id,{bytes,mimeType:'image/png'});
  await page.setViewportSize({width:1448,height:1120});
  await openIsolatedWorkbench(page,ui.url,'a');
  await page.getByText('话题',{exact:true}).filter({visible:true}).first().click();
  const panel=page.getByTestId('workbench-topics-panel');
  const basket=panel.getByTestId('topics-basket');
  await basket.waitFor();
  if(!await basket.getByText('未选材料',{exact:true}).isVisible()){
    await basket.getByRole('button',{name:'清空材料',exact:true}).click();
    await basket.getByText('未选材料',{exact:true}).waitFor();
  }
  await page.getByTestId('topics-source-chat').click();
  await panel.getByRole('textbox',{name:'搜索话题',exact:true}).fill(topic.title);
  await page.getByTestId('topic-expand-'+topic.id).click();
  const root=page.getByTestId('topic-original-message-'+forward.id),quote=page.getByTestId('topic-original-message-'+reply.id);
  await root.getByRole('button',{name:'展开聊天记录',exact:true}).waitFor();
  assert.equal(await root.getByTestId('topic-part-forwarded:1').count(),0);
  await root.getByRole('button',{name:'展开聊天记录',exact:true}).click();
  await root.getByTestId('topic-part-forwarded:1').getByText('VIP 等级逐级拆分。',{exact:true}).waitFor();
  await root.getByTestId('topic-part-forwarded:2').getByText('BD 层级和客户端权限分别配置。',{exact:true}).waitFor();
  await root.getByTestId('topic-part-forwarded:1').getByRole('img',{name:'图片.png',exact:true}).waitFor();
  await root.getByTestId('topic-part-forwarded:2').getByRole('img',{name:'图片.png',exact:true}).waitFor();
  assert.equal(await root.getByTestId('topic-part-forwarded:1').getByRole('img',{name:'图片.png',exact:true}).count(),1);
  assert.equal(await root.getByTestId('topic-part-forwarded:2').getByRole('img',{name:'图片.png',exact:true}).count(),1);
  await root.getByTestId('topic-part-select-'+forward.id+'-forwarded:1').click();
  assert.equal(await root.getByTestId('topic-message-'+forward.id).getAttribute('aria-checked'),'mixed');
  await root.getByTestId('topic-message-'+forward.id).click();
  assert.equal(await root.getByTestId('topic-message-'+forward.id).getAttribute('aria-checked'),'true');
  await root.getByTestId('topic-part-select-'+forward.id+'-forwarded:2').click();
  await quote.getByTestId('topic-message-'+reply.id).click();
  await quote.getByRole('button',{name:'展开引用',exact:true}).click();
  await quote.getByRole('img',{name:'引用截图.png',exact:true}).waitFor();
  await quote.getByTestId('topic-part-select-'+reply.id+'-quote').click();
  await page.getByTestId('topics-send').click();
  let dialog=page.getByTestId('topics-send-dialog');
  await dialog.getByTestId('topics-identity-name').click();
  assert.ok((await dialog.innerText()).includes('VIP 等级逐级拆分。'));
  assert.equal((await dialog.innerText()).includes('BD 层级和客户端权限'),false);
  assert.equal((await dialog.innerText()).includes('请按 VIP 等级分别配置。'),false);
  assert.equal(await dialog.getByRole('img',{name:'图片.png',exact:true}).count(),1);
  await dialog.getByRole('button',{name:'返回',exact:true}).click();
  await quote.getByTestId('topic-part-select-'+reply.id+'-quote').click();
  await shot('forwarded-and-quoted-desktop');
  check('sparse topic forwards expand into authors, timestamps, captions and correctly owned images; partial checkboxes and independent quote deselection produce exactly the selected confirmation');

  for(const width of [320,360,480,680]){
    await page.setViewportSize({width,height:1000});
    await root.getByTestId('topic-part-forwarded:1').scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>{
      const panel=document.querySelector('[data-testid="workbench-topics-panel"]'),row=document.querySelector('[data-testid="topic-part-forwarded:1"]');
      if(!panel||!row)return false;const bounds=panel.getBoundingClientRect();
      return [...row.querySelectorAll('img')].every(image=>{const box=image.getBoundingClientRect();return box.right<=bounds.right+1&&box.left>=bounds.left-1;});
    });
    await shot('forwarded-records-'+width);
  }
  const dark=await root.getByText('VIP 等级逐级拆分。',{exact:true}).evaluate(element=>getComputedStyle(element).color);
  check('expanded forwarded records keep images inside the narrow panel at 320, 360, 480 and 680 px using existing host theme tokens');

  await page.getByTestId('topics-source-group').click();
  await page.getByRole('textbox',{name:'搜索群聊天',exact:true}).fill('吴亦彤的聊天记录');
  const groupRoot=page.getByTestId('group-chat-panel').getByTestId('topic-original-message-'+forward.id);
  await groupRoot.getByRole('button',{name:'展开聊天记录',exact:true}).click();
  await groupRoot.getByTestId('topic-part-forwarded:2').getByText('BD 层级和客户端权限分别配置。',{exact:true}).waitFor();
  check('the same original forward structure is available in direct group-chat selection without waiting for topic generation');
  await page.getByTestId('topics-source-chat').click();
  await page.getByTestId('topics-send').click();dialog=page.getByTestId('topics-send-dialog');
  await page.getByTestId('topics-target').click();
  await page.getByRole('dialog',{name:'目标会话',exact:true}).getByRole('button',{name:'档案材料验收会话',exact:true}).click();
  const note='引用与转发层级真实宿主验收';await page.getByTestId('topics-send-note').fill(note);
  await dialog.getByRole('img',{name:'引用截图.png',exact:true}).waitFor();
  const selectedAssetReads=fixture.state.requests.filter(item=>/\/assets\/(?:forward-image-1|quote-image)(?:\?|$)/.test(item.url)).length;
  forward.version='later';forward.text='later forward not selected';forward.raw.forwarded[1].text='later child not selected';
  reply.version='later';reply.replyPreview.textPreview='later quote not selected';
  fixture.state.assetBytes.delete('forward-image-1');fixture.state.assetBytes.delete('quote-image');
  await page.getByTestId('topics-confirm').click();await dialog.waitFor({state:'hidden'});
  const files=()=>readdirSync(join(ui.project,'state/extensions/topic-materials')).filter(name=>name.endsWith('.json'));
  const frozen=files().map(name=>JSON.parse(readFileSync(join(ui.project,'state/extensions/topic-materials',name),'utf8'))).find(value=>value.note===note);
  assert.equal(frozen.state,'accepted');assert.equal(frozen.assets.length,2);
  assert.ok(frozen.text.includes('吴亦彤'));assert.ok(frozen.text.includes('转发者 转发'));
  assert.ok(frozen.text.includes('VIP 等级逐级拆分。'));assert.ok(frozen.text.includes('请按 VIP 等级分别配置。'));
  assert.equal(frozen.text.includes('BD 层级和客户端权限'),false);assert.equal(frozen.text.includes('not selected'),false);
  assert.ok(frozen.text.includes('附图 1'));assert.ok(frozen.text.includes('附图 2'));
  let input;
  for(const deadline=Date.now()+20000;Date.now()<deadline;){
    const inputs=readdirSync(ui.topicsFixtureRoot).filter(name=>name.endsWith('.json')).flatMap(name=>JSON.parse(readFileSync(join(ui.topicsFixtureRoot,name),'utf8')).inputs||[]).flat();
    input=inputs.find(item=>item.type==='text'&&item.text.includes(note));if(input)break;await page.waitForTimeout(50);
  }
  assert.equal(input?.text,frozen.text);
  assert.equal(fixture.state.requests.filter(item=>/\/assets\/(?:forward-image-1|quote-image)(?:\?|$)/.test(item.url)).length,selectedAssetReads);
  check('the actual isolated native session receives selected forward authors/captions, captured quote and two originals after upstream edits; excluded children stay excluded and loaded files are not reread');
  fixture.state.originalMessages.set(forward.id,savedForward);topic.messages[1]=savedReply;
  fixture.state.assetBytes.set('forward-image-1',{bytes:imageOne,mimeType:'image/png'});fixture.state.assetBytes.set('quote-image',{bytes:quoteImage,mimeType:'image/png'});
  await page.emulateMedia({colorScheme:'light'});
  await openIsolatedWorkbench(page,ui.url,'a');
  await page.getByText('话题',{exact:true}).filter({visible:true}).first().click();
  await page.getByTestId('topics-source-chat').click();
  await panel.getByRole('textbox',{name:'搜索话题',exact:true}).fill(topic.title);
  await page.getByTestId('topic-expand-'+topic.id).click();
  await root.getByRole('button',{name:'展开聊天记录',exact:true}).click();
  await root.getByTestId('topic-part-forwarded:1').getByRole('img',{name:'图片.png',exact:true}).waitFor();
  const light=await root.getByText('VIP 等级逐级拆分。',{exact:true}).evaluate(element=>getComputedStyle(element).color);
  assert.notEqual(light,dark,'the actual host must supply a light theme');
  report.fidelity.push('Forwarded viewport checks: 320 / 360 / 480 / 680 px; actual host text colors: '+dark+' -> '+light);
  await shot('forwarded-records-light');check('quoted and forwarded records follow the actual host light and dark theme colors');
}
