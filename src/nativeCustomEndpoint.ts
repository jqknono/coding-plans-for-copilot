import * as vscode from 'vscode';
import type { ConfigStore, VendorConfig } from './config/configStore';
import { isSafeEndpointUrl, toNativeEndpointModels } from './config/chatLanguageModelsConfig';
import { SETUP_NATIVE_ENDPOINT_COMMAND } from './constants';
import { getMessage } from './i18n/i18n';
import { NativePlanUsage } from './planUsageStatus';
import { ModelDiscoveryService } from './providers/modelDiscoveryService';

// The old nativeEndpointGuideShown flag only meant a notification was sent.
const GUIDE_ACKNOWLEDGED = 'nativeEndpointGuideAcknowledged';

/** Configuration assistance only. The native provider and its secrets belong to VS Code. */
export class NativeCustomEndpoint implements vscode.Disposable {
  private readonly discovery: ModelDiscoveryService;
  readonly usage: NativePlanUsage;
  private refreshing = false;
  private readonly guideState: vscode.Memento;

  constructor(context: vscode.ExtensionContext, private readonly store: ConfigStore) {
    this.discovery = new ModelDiscoveryService(store);
    this.usage = new NativePlanUsage(store, context.workspaceState);
    this.guideState = context.globalState;
    context.subscriptions.push(this, vscode.commands.registerCommand(SETUP_NATIVE_ENDPOINT_COMMAND, () => this.setup()));
    if (!this.guideState.get<boolean>(GUIDE_ACKNOWLEDGED)) {
      const action = getMessage('nativeSetup');
      const skip = getMessage('nativeSkipGuide');
      void vscode.window.showInformationMessage(getMessage('nativeWelcome'), action, skip).then(async (choice) => {
        if (this.discovery.disposed) { return; }
        if (choice === action) { await this.setup(); }
        if (choice === skip) { await this.guideState.update(GUIDE_ACKNOWLEDGED, true); }
      });
    }
  }

  dispose(): void {
    this.discovery.dispose();
    this.usage.dispose();
  }

  async setup(vendor?: VendorConfig): Promise<void> {
    const pick = await vscode.window.showQuickPick([
      { label: getMessage('nativeOpen'), detail: getMessage('nativeReuse'), action: 'open' },
      { label: getMessage('nativeExport'), detail: getMessage('nativeExportDetail'), action: 'export' },
      { label: getMessage('nativeOpenJson'), detail: getMessage('nativeJsonDetail'), action: 'json' },
    ], { title: getMessage('nativeSetup'), placeHolder: getMessage('nativeSetupHint') });
    if (!pick || this.discovery.disposed) { return; }
    if (!this.guideState.get<boolean>(GUIDE_ACKNOWLEDGED)) {
      void this.guideState.update(GUIDE_ACKNOWLEDGED, true);
    }
    if (pick.action === 'export') { return this.exportModels(vendor); }
    await this.openNativeEditor(pick.action);
  }

  private async openNativeEditor(action: string): Promise<void> {
    const json = action === 'json';
    const command = json ? 'workbench.action.openLanguageModelsJson' : 'workbench.action.chat.manage';
    try {
      if ((await vscode.commands.getCommands(true)).includes(command)) {
        await vscode.commands.executeCommand(command);
        return;
      }
    } catch {
      // Workbench actions vary across VS Code versions. Never edit Profile files ourselves.
    }
    void vscode.window.showInformationMessage(getMessage(json ? 'nativeManualJson' : 'nativeManualSetup'));
  }

  async selectUsage(vendor: VendorConfig): Promise<void> {
    if (!vendor.usageUrl || !isSafeEndpointUrl(vendor.usageUrl) || !isSafeEndpointUrl(vendor.baseUrl)) {
      void vscode.window.showWarningMessage(getMessage('nativeUsageInvalid'));
      return;
    }
    const confirm = getMessage('nativeStartUsage');
    const choice = await vscode.window.showInformationMessage(
      getMessage('nativeUsageConfirm', vendor.name, vendor.usageUrl), { modal: true }, confirm,
    );
    if (choice === confirm && !this.discovery.disposed) { await this.usage.select(vendor); }
  }

  /** Update only coding-plans.vendors. No workbench model refresh or registration fallback. */
  async refresh(vendorName?: string): Promise<void> {
    if (this.refreshing || this.discovery.disposed) { return; }
    this.refreshing = true;
    const updated: string[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];
    try {
      const vendors = this.store.getVendors();
      for (const vendor of vendors) {
        if (this.discovery.disposed) { return; }
        if (vendorName !== undefined && vendor.name !== vendorName) { continue; }
        try {
          if (!vendor.useModelsEndpoint) { skipped.push(vendor.name); continue; }
          if (!isSafeEndpointUrl(vendor.baseUrl) || vendors.filter((v) => v.name === vendor.name).length !== 1) {
            failed.push(vendor.name);
            continue;
          }
          const key = await this.store.getApiKey(vendor.name);
          if (!key) { skipped.push(vendor.name); continue; }
          const result = await this.discovery.discoverAndMerge(vendor, key);
          if (this.discovery.disposed) { return; }
          if (result.kind !== 'resolved' || !result.models.length) {
            failed.push(vendor.name);
            continue;
          }
          await this.store.updateVendorModels(vendor.name, result.models);
          updated.push(vendor.name);
        } catch {
          failed.push(vendor.name);
        }
      }
    } finally {
      this.refreshing = false;
    }
    if (this.discovery.disposed) { return; }
    const summary = getMessage('nativeRefreshResult', updated.join(', ') || '—', skipped.join(', ') || '—', failed.join(', ') || '—');
    if (!updated.length) {
      void vscode.window.showWarningMessage(summary);
      return;
    }
    const action = getMessage('nativeExport');
    void vscode.window.showInformationMessage(summary, action).then((choice) => {
      if (choice === action && !this.discovery.disposed) {
        return this.exportModels(vendorName ? this.store.getVendor(vendorName) : undefined);
      }
      return undefined;
    });
  }

  private async exportModels(vendor?: VendorConfig): Promise<void> {
    if (!vendor) {
      const vendors = this.store.getVendors().filter((v) => v.models.some((m) => m.enabled !== false));
      if (vendors.length) {
        const pick = await vscode.window.showQuickPick(vendors.map((v) => ({ label: v.name, vendor: v })), {
          placeHolder: getMessage('copyModelAsChatLanguageModelSelectVendor'),
        });
        if (!pick) { return; }
        vendor = pick.vendor;
      }
    }
    const models = vendor?.models.filter((m) => m.enabled !== false);
    if (!vendor || !models?.length) {
      const refresh = getMessage('manageActionRefreshModels');
      const settings = getMessage('manageActionOpenSettings');
      const choice = await vscode.window.showWarningMessage(getMessage('nativeNoModels'), refresh, settings);
      if (choice === refresh) { await this.refresh(vendor?.name); }
      if (choice === settings) { await vscode.commands.executeCommand('workbench.action.openSettings', 'coding-plans.vendors'); }
      return;
    }
    if (!isSafeEndpointUrl(vendor.baseUrl)) {
      void vscode.window.showWarningMessage(getMessage('nativeUnsafeEndpoint'));
      return;
    }
    const picks = await vscode.window.showQuickPick(models.map((model) => ({
      label: model.name, description: model.apiStyle, picked: true, model,
    })), { title: getMessage('nativeExport'), placeHolder: vendor.name, canPickMany: true });
    if (!picks?.length) { return; }
    let serialized: string;
    try {
      const items = toNativeEndpointModels(vendor, picks.map((pick) => pick.model));
      serialized = JSON.stringify(items, null, 2);
    } catch (error) {
      void vscode.window.showWarningMessage(error instanceof Error ? error.message : getMessage('nativeInvalidModelId'));
      return;
    }
    const copy = getMessage('nativeCopy');
    const confirmed = await vscode.window.showInformationMessage(
      getMessage('nativeConfirmExport', vendor.name, picks.length),
      { modal: true, detail: getMessage('nativeReview', vendor.baseUrl, [...new Set(picks.map((p) => p.description))].join(', ')) },
      copy,
    );
    if (confirmed !== copy || this.discovery.disposed) { return; }
    try {
      await vscode.env.clipboard.writeText(serialized);
    } catch {
      void vscode.window.showErrorMessage(getMessage('nativeCopyFailed'));
      return;
    }
    const json = getMessage('nativeOpenJson');
    const open = getMessage('nativeOpen');
    const choice = await vscode.window.showInformationMessage(getMessage('nativePaste'), json, open);
    if (this.discovery.disposed) { return; }
    if (choice === json) { await this.openNativeEditor('json'); }
    if (choice === open) { await this.openNativeEditor('open'); }
  }
}
