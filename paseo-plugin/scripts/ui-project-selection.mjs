/** The global entry has no workspace context, so test fixtures choose explicitly. */
export async function selectGlobalWorkbenchProject(page, projectName, ready) {
  const chooser = page.getByText(/^(Select project|选择项目)$/).filter({ visible: true }).first();
  // A remounted panel can restore a non-Git tab. Its caller can wait for
  // that view without requiring the inactive Repositories list to render.
  ready ??= page.getByText(/^(Repositories|仓库)$/).filter({ visible: true }).first();
  const state = await Promise.race([
    chooser.waitFor({ timeout: 30000 }).then(() => "choose"),
    ready.waitFor({ timeout: 30000 }).then(() => "ready"),
  ]);
  if (state === "choose") {
    await page.getByText(projectName, { exact: true }).filter({ visible: true }).last().click();
    await ready.waitFor({ timeout: 30000 });
  }
}

export async function openGlobalWorkbench(page, projectName) {
  // First-run consent and the cold plugin bundle load share this action budget.
  await page.getByRole("button", { name: "Workspace Workbench", exact: true }).first().click({ timeout: 30000 });
  await selectGlobalWorkbenchProject(page, projectName);
}

/** Fresh isolated homes can require direct connection and onboarding before the plugin entry. */
export async function openIsolatedWorkbench(page, url, projectName) {
  await configureIsolatedPluginConsent(page,url);
  await page.goto(url);
  const direct=page.getByText(/^(Direct connection|直接连接)$/).first();
  if(await direct.isVisible().catch(()=>false)){
    await direct.click();await page.getByPlaceholder('localhost',{exact:true}).fill('127.0.0.1');
    await page.getByPlaceholder('6767',{exact:true}).fill(new URL(url).port);
    await page.getByRole('button',{name:/^(Connect|连接)$/,exact:true}).click();
  }
  const skip=page.getByRole('button',{name:/^(Skip setup|跳过设置)$/,exact:true});
  await Promise.race([skip.waitFor().catch(()=>{}),page.getByRole('button',{name:'Workspace Workbench',exact:true}).first().waitFor()]);
  if(await skip.isVisible().catch(()=>false)){
    // The isolated plugin-consent handler may dismiss onboarding concurrently.
    try{await skip.evaluate(button=>button.click());}
    catch(error){if(await skip.isVisible().catch(()=>false))throw error;}
  }
  await openGlobalWorkbench(page,projectName);
}

const consentPages=new WeakSet();
/** Test-only approval through the actual host UI, restricted to an isolated loopback host. */
export async function configureIsolatedPluginConsent(page,url){
 const origin=new URL(url);if(!['127.0.0.1','localhost'].includes(origin.hostname)||!origin.port)throw Error('isolated_ui_origin_required');
 if(consentPages.has(page))return;consentPages.add(page);
 await page.addLocatorHandler(page.getByTestId('plugin-execution-approval'),async approval=>{
  if(new URL(page.url()).origin!==origin.origin||!(await approval.innerText()).includes('workspace-workbench-paseo'))throw Error('unexpected_plugin_approval');
  const onboarding=page.getByTestId('onboarding-modal');
  if(await onboarding.isVisible())await onboarding.getByRole('button',{name:/^(Skip setup|跳过设置)$/,exact:true}).evaluate(button=>button.click());
  await approval.getByRole('button',{name:/^(Allow|允许)$/,exact:true}).click();
 });
}
