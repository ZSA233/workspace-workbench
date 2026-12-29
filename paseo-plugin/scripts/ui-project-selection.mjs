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
  await openGlobalWorkbench(page,projectName);
}

const consentPages = new WeakSet();
/** Test-only approval through the actual host UI, restricted to an isolated loopback host. */
export async function configureIsolatedPluginConsent(page, url) {
  const origin = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname) || !origin.port) throw Error('isolated_ui_origin_required');
  if (consentPages.has(page)) return;
  consentPages.add(page);

  const onboarding = page.getByTestId('onboarding-modal');
  async function dismissSetup() {
    if (new URL(page.url()).origin !== origin.origin) throw Error('unexpected_onboarding_origin');
    // The two dialogs can overlap. Dismiss only optional first-run setup.
    const skip = onboarding.getByRole('button', { name:/^(Skip setup|跳过设置)$/, exact:true });
    await skip.evaluate(button => button.click(), undefined, { timeout:5000 });
    await onboarding.waitFor({ state:'hidden', timeout:5000 });
  }
  // A single owner avoids racing another wait for a button already dismissed.
  await page.addLocatorHandler(onboarding, dismissSetup);
  await page.addLocatorHandler(page.getByTestId('plugin-execution-approval'), async approval => {
    const validate = async () => {
      if (new URL(page.url()).origin !== origin.origin || !(await approval.innerText()).includes('workspace-workbench-paseo'))
        throw Error('unexpected_plugin_approval');
    };
    await validate();
    const allow = approval.getByRole('button', { name:/^(Allow|允许)$/, exact:true });
    // No second handler runs while Playwright is already handling consent.
    // Wait out an onboarding dialog that mounts during this action.
    if (await onboarding.isVisible()) await dismissSetup();
    try {
      await allow.click({ trial:true, timeout:2000 });
    } catch (error) {
      if (error.name !== 'TimeoutError' || !(await onboarding.isVisible())) throw error;
      await dismissSetup();
    }
    await validate();
    await allow.click({timeout:5000});
  });
}
