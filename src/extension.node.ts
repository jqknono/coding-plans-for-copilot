import * as vscode from 'vscode';
import { getRecentCommitMessages } from './commitMessageHistory.node';
import { activate as activateCore, deactivate as deactivateCore } from './extension';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  await activateCore(context, getRecentCommitMessages);
}

export function deactivate(): void {
  deactivateCore();
}