import assert from 'node:assert/strict';

/** Isolated host only. Hold the selector read while real session discovery and
 * Git creation complete. No fabricated responses or timing-dependent sleeps. */
export async function verifyLinkedWorkspaceUI({page, config, makeAgent, nativeOpen, query, organize, check}) {
  await page.setViewportSize({width:1440,height:1000});
  const fresh = await makeAgent('新会话工作区切换');
  await nativeOpen(fresh.title);
  const panel = page.getByTestId('workbench-project-panel').filter({visible:true}).last();
  const selector = panel.getByTestId('workbench-workspace-selector-toggle');
  const session = panel.getByRole('tab',{name:/^(会话|Session)$/});
  const git = panel.getByRole('tab',{name:'Git',exact:true});
  await git.click();
  await selector.getByText('Main workspace',{exact:true}).waitFor();

  await page.evaluate(project => {
    const send = WebSocket.prototype.send, held = [];
    WebSocket.prototype.send = function(data) {
      if (typeof data === 'string' && data.includes('workspace.list')) {
        const envelope = JSON.parse(data);
        const rpc = envelope.type === 'session' ? envelope.message : envelope;
        if (rpc.type === 'plugin.rpc.invoke.request' && rpc.input?.projectConfig === project &&
            rpc.input.method === 'workspace.list') {
          held.push(() => send.call(this,data));
          return;
        }
      }
      return send.call(this,data);
    };
    window.releaseWorkbenchRoster = () => {
      WebSocket.prototype.send = send;
      delete window.releaseWorkbenchRoster;
      for (const forward of held) forward();
      return held.length;
    };
  },config);
  const id = 'new-session-checkout';
  let reads;
  try {
    await query('workspace.create',{name:id,repositories:['one'],contextAgentId:fresh.agent.id});
    await organize({action:'session.associations',targetId:fresh.id,linkedOnly:true});
    await session.click();
    const row = panel.getByRole('button',{name:'打开工作区：'+id,exact:true});
    await row.click();
    await row.getByTestId('linked-workspace-opening').waitFor({timeout:5000});
    assert.equal(await session.getAttribute('aria-selected'),'true');
  } finally {
    reads = await page.evaluate(()=>window.releaseWorkbenchRoster());
  }
  assert.ok(reads>0);
  await selector.getByText(id,{exact:true}).waitFor();
  await panel.getByText('obs/'+id+'/one',{exact:true}).first().waitFor();
  assert.equal(await git.getAttribute('aria-selected'),'true');
  await session.click();
  await panel.getByTestId('session-workspace-'+id).waitFor();
  await selector.getByText(id,{exact:true}).waitFor();
  check('a single early click waits for the exact new Workspace, opens its Git branch and stays selected on return');
}
