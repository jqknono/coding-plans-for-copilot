import assert from 'node:assert/strict';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { activate, deactivate } from '../extension';
import { getMessage } from '../i18n/i18n';
import { NATIVE_ENDPOINT_SETTING_KEY, SETUP_NATIVE_ENDPOINT_COMMAND } from '../constants';
import type { VendorConfig } from '../config/configStore';
import type { VscodeTestHost } from './runTest';

function memento() {
  const values = new Map<string, unknown>();
  return {
    get: (key: string) => values.get(key),
    async update(key: string, value: unknown) {
      if (value === undefined) { values.delete(key); } else { values.set(key, value); }
    },
  };
}

/** Use real activation paths, including callbacks that used to re-register the provider. */
export async function runOperatingModeTests(): Promise<void> {
  const { testState: ui } = require('vscode') as VscodeTestHost;
  const { registrations, registeredCommands, executedCommands, modelQueries, clipboardWrites } = ui;
  const config = vscode.workspace.getConfiguration('coding-plans');
  const update = (key: string, value: unknown) => config.update(key, value, vscode.ConfigurationTarget.Global);
  const run = (id: string) => vscode.commands.executeCommand(`coding-plans.${id}`);
  const count = (id: string) => executedCommands.filter((entry) => entry.command === id).length;
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const vendors: VendorConfig[] = ['A', 'B'].map((name) => ({
    name, baseUrl: `https://${name.toLowerCase()}.example.test/v1`,
    usageUrl: `https://${name.toLowerCase()}.example.test/quota`,
    defaultApiStyle: 'messages', defaultVision: false, useModelsEndpoint: name === 'A',
    models: [{ name: 'existing', streaming: false, contextWindow: 16000 }],
  }));
  const keys = new Map(vendors.map((v) => [`coding-plans.vendor.apiKey.${v.name}`, `fixture-${v.name}`]));
  const reads: string[] = [];
  const globalState = memento();
  const workspaceState = memento();
  const context = {
    extension: { id: 'test.coding-plans' }, subscriptions: [] as vscode.Disposable[], globalState, workspaceState,
    secrets: {
      async get(key: string) { reads.push(key); return keys.get(key); },
      async store(key: string, value: string) { keys.set(key, value); },
      async delete(key: string) { keys.delete(key); },
    },
  } as unknown as vscode.ExtensionContext;
  const close = () => {
    deactivate();
    context.subscriptions.splice(0).forEach((d) => d.dispose());
  };
  const chooseUsage = async (vendor: string) => {
    ui.enqueueQuickPickSelection(vendor);
    ui.enqueueQuickPickSelection({ action: 'usage' });
    ui.informationSelections.push(getMessage('nativeStartUsage'));
    await run('manage');
    mock.timers.tick(1000);
    await flush();
  };
  const fetchBefore = globalThis.fetch;
  const requests: { url: string; init?: RequestInit }[] = [];
  let finishOldUsage: ((response: Response) => void) | undefined;
  let finishDiscovery: ((response: Response) => void) | undefined;
  let discovery: 'ok' | 'empty' | 'pending' | 'error' = 'ok';
  const quota = (percentage: number) => Response.json({ data: { limits: [
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage },
  ] } });
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.startsWith('https://models.dev/')) { return Response.json({}); }
    if (url === `${vendors[0].baseUrl}/models`) {
      if (discovery === 'error') { return new Response('', { status: 401 }); }
      if (discovery === 'pending') { return new Promise((resolve) => { finishDiscovery = resolve; }); }
      return Response.json({ data: discovery === 'empty' ? [] : [{ id: 'existing' }, { id: 'new' }, { id: 'new' }] });
    }
    if (url === vendors[0].usageUrl) { return new Promise((resolve) => { finishOldUsage = resolve; }); }
    if (url === vendors[1].usageUrl) { return quota(24); }
    throw new Error('Unexpected network request');
  };
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    ui.clearQueuedInputs();
    executedCommands.length = registrations.length = modelQueries.length = clipboardWrites.length = 0;
    await update('vendors', vendors);
    await update(NATIVE_ENDPOINT_SETTING_KEY, true);
    await globalState.update('nativeEndpointGuideShown', true);
    await activate(context);
    await flush();
    const welcome = ui.shownInformationMessages.at(-1);
    assert.equal(welcome?.message, getMessage('nativeWelcome'), 'legacy shown flag does not prove guide was used');
    assert.ok(welcome?.items.includes(getMessage('nativeSkipGuide')));
    assert.equal(globalState.get('nativeEndpointGuideAcknowledged'), undefined, 'missed notification is not consent');
    const nativeItem = ui.createdStatusBarItems.at(-1)!;
    assert.equal(registeredCommands.has(SETUP_NATIVE_ENDPOINT_COMMAND), true);
    for (const id of ['generateCommitMessage', 'selectCommitMessageModel', 'terminalIntent.focus', 'terminalIntent.clear']) {
      assert.equal(registeredCommands.has(`coding-plans.${id}`), false);
    }
    assert.deepEqual(executedCommands.find((c) => c.command === 'setContext')?.args, ['coding-plans.activeMode', 'native']);
    ui.modelChanges.fire();
    mock.timers.tick(301000);
    await flush();
    assert.equal(reads.length, 0, 'no implicit credential access or first-vendor fallback');
    assert.equal(requests.length, 0);
    assert.equal(registrations.length, 0);

    // The top-level guide must also be available with vendors already configured.
    ui.enqueueQuickPickSelection(getMessage('nativeSetup'));
    await run('manage');
    assert.deepEqual(ui.shownQuickPicks.at(-1)?.items.map((i) => (i as { action: string }).action), ['open', 'export', 'json']);
    assert.equal(globalState.get('nativeEndpointGuideAcknowledged'), undefined, 'cancelled picker keeps the reminder');
    ui.enqueueQuickPickSelection({ action: 'open' });
    await vscode.commands.executeCommand(SETUP_NATIVE_ENDPOINT_COMMAND);
    assert.equal(ui.shownInformationMessages.at(-1)?.message, getMessage('nativeManualSetup'));
    assert.equal(globalState.get('nativeEndpointGuideAcknowledged'), true);
    ui.enqueueQuickPickSelection({ action: 'json' });
    await vscode.commands.executeCommand(SETUP_NATIVE_ENDPOINT_COMMAND);
    assert.equal(ui.shownInformationMessages.at(-1)?.message, getMessage('nativeManualJson'));
    const openJson = 'workbench.action.openLanguageModelsJson';
    const editor = vscode.commands.registerCommand(openJson, () => undefined);
    try {
      for (const accept of [false, true]) {
        ui.enqueueQuickPickSelection({ action: 'export' });
        ui.enqueueQuickPickSelection('A');
        ui.enqueueQuickPickSelection([{ model: vendors[0].models[0], description: 'messages' }]);
        if (accept) { ui.informationSelections.push(getMessage('nativeCopy'), getMessage('nativeOpenJson')); }
        await vscode.commands.executeCommand(SETUP_NATIVE_ENDPOINT_COMMAND);
        assert.equal(clipboardWrites.length, Number(accept));
        assert.equal(count(openJson), Number(accept));
      }
    } finally { editor.dispose(); }
    assert.equal(JSON.parse(clipboardWrites[0])[0].streaming, false);
    assert.doesNotMatch(clipboardWrites[0], /fixture-|apiKey|usageUrl/);
    assert.deepEqual(config.get('vendors'), vendors);
    assert.equal(reads.length, 0);
    assert.equal(requests.length, 0);

    await run('refreshModels');
    const refreshed = config.get<VendorConfig[]>('vendors')!;
    assert.equal(refreshed[0].models.length, 2);
    assert.equal(refreshed[0].models[0].streaming, false);
    assert.deepEqual(refreshed[1], vendors[1]);
    assert.equal(new Headers(requests[0].init?.headers).get('x-api-key'), 'fixture-A');
    for (const req of requests.slice(1)) {
      assert.match(req.url, /^https:\/\/models\.dev\//);
      assert.equal(new Headers(req.init?.headers).has('x-api-key'), false);
    }
    for (const outcome of ['empty', 'error'] as const) {
      discovery = outcome;
      await run('updateModels');
      assert.deepEqual(config.get('vendors'), refreshed);
    }
    discovery = 'pending';
    const pending = run('refreshModels');
    await flush();
    const changed = structuredClone(refreshed);
    changed[0].models[0].streaming = true;
    await update('vendors', changed);
    assert.ok(finishDiscovery);
    finishDiscovery(Response.json({ data: [{ id: 'obsolete' }] }));
    await pending;
    assert.deepEqual(config.get('vendors'), changed, 'pending results must not overwrite later settings');
    assert.equal(modelQueries.length, 0);
    assert.equal(registrations.length, 0);

    await chooseUsage('A');
    assert.ok(finishOldUsage);
    const previous = requests.at(-1)!;
    assert.equal(new Headers(previous.init?.headers).get('authorization'), 'Bearer fixture-A');
    await chooseUsage('B');
    assert.equal(previous.init?.signal?.aborted, true);
    assert.equal(new Headers(requests.at(-1)?.init?.headers).get('authorization'), 'Bearer fixture-B');
    finishOldUsage(quota(99));
    await flush();
    assert.match(String(nativeItem.text), /B.*24%/);
    assert.doesNotMatch(String(nativeItem.text), /Ctx|99%/);
    close();
    await activate(context);
    mock.timers.tick(1000);
    await flush();
    assert.equal(requests.filter((req) => req.url === vendors[1].usageUrl).length, 2, 'restore the selected account only');
    const changedEndpoint = structuredClone(changed);
    changedEndpoint[1].usageUrl = 'https://different.example.test/quota';
    await update('vendors', changedEndpoint);
    const stopped = requests.length;
    mock.timers.tick(301000);
    await flush();
    assert.equal(requests.length, stopped, 'do not transfer credentials to a changed URL');
    await update('vendors', changed);
    await chooseUsage('B');
    ui.enqueueQuickPickSelection('B');
    ui.enqueueQuickPickSelection({ action: 'stopUsage' });
    await run('manage');
    mock.timers.tick(301000);
    await flush();
    assert.equal(requests.length, stopped + 1, 'explicit stop cancels future polls');
    keys.delete('coding-plans.vendor.apiKey.B');
    await chooseUsage('B');
    assert.equal(requests.length, stopped + 1, 'missing key cannot fall back to another vendor');
    assert.ok(requests.every((req) => (req.init?.method ?? 'GET') === 'GET'));

    const prompts = ui.shownInformationMessages.length;
    ui.informationSelections.push(getMessage('modeReloadLater'));
    await update(NATIVE_ENDPOINT_SETTING_KEY, false);
    await update(NATIVE_ENDPOINT_SETTING_KEY, false);
    await flush();
    assert.equal(ui.shownInformationMessages.length, prompts + 1);
    assert.equal(count('workbench.action.reloadWindow'), 0);
    assert.equal(count('setContext'), 2);
    assert.equal(registrations.length, 0);
    assert.equal(registeredCommands.has(SETUP_NATIVE_ENDPOINT_COMMAND), true);
    await update(NATIVE_ENDPOINT_SETTING_KEY, true);
    let oldChoice!: (value: string) => void;
    ui.informationSelections.push(new Promise<string>((resolve) => { oldChoice = resolve; }));
    await update(NATIVE_ENDPOINT_SETTING_KEY, false);
    await update(NATIVE_ENDPOINT_SETTING_KEY, true);
    oldChoice(getMessage('modeReloadNow'));
    await flush();
    assert.equal(count('workbench.action.reloadWindow'), 0, 'ignore a reverted prompt');
    ui.informationSelections.push(getMessage('modeReloadNow'));
    await update(NATIVE_ENDPOINT_SETTING_KEY, false);
    await flush();
    assert.equal(count('workbench.action.reloadWindow'), 1);
    assert.equal(registrations.length, 0);
    assert.equal(modelQueries.length, 0);
    close();
    assert.equal(registeredCommands.has(SETUP_NATIVE_ENDPOINT_COMMAND), false);

    await update('vendors', [vendors[0]]);
    await update('autoRefreshModels', false);
    await activate(context);
    await flush();
    assert.equal(registrations.at(-1)?.vendor, 'coding-plans');
    assert.equal(registeredCommands.has('coding-plans.generateCommitMessage'), true);
    assert.equal(registeredCommands.has('coding-plans.selectCommitMessageModel'), true);
    assert.equal(registeredCommands.has('coding-plans.terminalIntent.focus'), true);
    assert.equal(registeredCommands.has(SETUP_NATIVE_ENDPOINT_COMMAND), false);
    const sync = 'workbench.action.chat.refreshLanguageModels';
    const action = vscode.commands.registerCommand(sync, () => undefined);
    const synced = count(sync);
    const beforeRefresh = requests.length;
    const beforeMessages = ui.shownInformationMessages.length;
    discovery = 'error';
    ui.enqueueQuickPickSelection('A');
    ui.enqueueQuickPickSelection({ action: 'apiKey' });
    ui.enqueueInputBoxValue('updated-fixture');
    try {
      await run('manage');
      await flush();
      assert.equal(requests.length, beforeRefresh + 1, 'one manual discovery after saving the default provider key');
      assert.equal(count(sync), synced + 1, 'one workbench UI synchronization');
      assert.equal(ui.shownInformationMessages.length, beforeMessages + 1);
    } finally {
      action.dispose();
    }
    await update(NATIVE_ENDPOINT_SETTING_KEY, true);
    assert.equal(registrations.at(-1)?.disposed, false, 'no hot unregistration');
    close();
    assert.ok(registrations.every((item) => item.disposed));
    const before = registrations.length;
    await update('vendors', []);
    await activate(context);
    ui.enqueueQuickPickSelection({ action: 'export' });
    await vscode.commands.executeCommand(SETUP_NATIVE_ENDPOINT_COMMAND);
    assert.equal(ui.shownWarningMessages.at(-1)?.message, getMessage('nativeNoModels'));
    ui.modelChanges.fire();
    await flush();
    assert.equal(registrations.length, before);
    assert.equal(ui.shownInformationMessages.filter((m) => m.message === getMessage('nativeWelcome')).length, 1);
    close();
    await globalState.update('nativeEndpointGuideAcknowledged', undefined);
    ui.informationSelections.push(getMessage('nativeSkipGuide'));
    await activate(context);
    await flush();
    assert.equal(globalState.get('nativeEndpointGuideAcknowledged'), true, 'explicit opt-out suppresses future reminders');
    assert.ok(registeredCommands.has(SETUP_NATIVE_ENDPOINT_COMMAND), 'guide still accessible after opting out');
    const managerId = 'workbench.action.chat.manage';
    const manager = vscode.commands.registerCommand(managerId, () => undefined);
    try {
      ui.enqueueQuickPickSelection(getMessage('nativeOpen'));
      await run('manage'); // No vendors: open setup directly.
      assert.equal(count(managerId), 1);
    } finally { manager.dispose(); }
    console.log('PASS native setup: missed notification, menu entry, JSON editor, fallback and opt-out');
    console.log('PASS dual mode: native provider isolation, export, discovery, quota race, reload and rollback');
  } finally {
    close();
    mock.timers.reset();
    ui.clearQueuedInputs();
    globalThis.fetch = fetchBefore;
  }
}
