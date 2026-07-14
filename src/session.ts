import * as fs from 'fs/promises';
import * as vscode from 'vscode';
import { CommentManager } from './comments';
import * as git from './git';
import { ReviewStore } from './store';

const ACTIVE_KEY = 'codeReview.activeReview';

function sanitize(name: string): string {
  return name
    .trim()
    .replace(/[/\\:]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/-+$/, '');
}

export class SessionManager {
  private readonly statusItem: vscode.StatusBarItem;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: ReviewStore,
    private readonly manager: CommentManager,
    private readonly wsRoot: string
  ) {
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.statusItem.command = 'codeReview.switchReview';
    context.subscriptions.push(this.statusItem);
  }

  /** Re-activate the review that was active when the window was last closed. */
  async restore(): Promise<void> {
    const saved = this.context.workspaceState.get<string>(ACTIVE_KEY);
    if (saved) {
      await this.setActive(saved);
    } else {
      this.updateStatus();
    }
  }

  async setActive(name: string): Promise<void> {
    const clean = sanitize(name);
    if (!clean) {
      return;
    }
    this.store.setReview(clean);
    await this.context.workspaceState.update(ACTIVE_KEY, clean);
    await this.store.load();
    this.manager.rebuild();
    this.updateStatus();
  }

  private updateStatus(): void {
    const name = this.store.reviewName;
    this.statusItem.text = name
      ? `$(comment-discussion) ${name}`
      : '$(comment-discussion) No review';
    this.statusItem.tooltip = name
      ? `Active code review: ${name}\nFile: ${this.store.filePath}\nClick to switch or start another review.`
      : 'Click to start a code review';
    this.statusItem.show();
  }

  private async defaultName(): Promise<string> {
    const branch = await git.branch(this.wsRoot);
    const base = branch && branch !== 'HEAD' ? branch : 'review';
    const date = new Date().toISOString().slice(0, 10);
    return sanitize(`${base}-${date}`);
  }

  async newReview(): Promise<string | undefined> {
    const input = await vscode.window.showInputBox({
      title: 'Review name',
      value: await this.defaultName(),
      prompt: 'Creates <reviews folder>/<name>.json — draft: <name>.draft.md, export: <name>.md',
      ignoreFocusOut: true,
      validateInput: (v) => (sanitize(v) ? undefined : 'Enter a name')
    });
    if (!input) {
      return undefined;
    }
    await this.setActive(input);
    await this.store.ensureFile();
    return this.store.reviewName;
  }

  async switchReview(): Promise<void> {
    let existing: string[] = [];
    try {
      existing = (await fs.readdir(this.store.reviewsFolder))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -'.json'.length))
        .sort();
    } catch {
      // reviews folder doesn't exist yet
    }
    const NEW_ITEM = '$(add) New review…';
    const items: vscode.QuickPickItem[] = [
      { label: NEW_ITEM, description: 'Start a fresh review (default name: branch + date)' },
      ...existing.map((name) => ({
        label: name,
        description: name === this.store.reviewName ? 'active' : undefined
      }))
    ];
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Switch review',
      placeHolder: this.store.reviewName
        ? `Active: ${this.store.reviewName}`
        : 'No active review yet'
    });
    if (!pick) {
      return;
    }
    if (pick.label === NEW_ITEM) {
      await this.newReview();
      return;
    }
    await this.setActive(pick.label);
  }

  /** Prompt for a review name if none is active yet. Returns false if the user bailed. */
  async ensureActive(): Promise<boolean> {
    if (this.store.reviewName) {
      return true;
    }
    return (await this.newReview()) !== undefined;
  }
}
