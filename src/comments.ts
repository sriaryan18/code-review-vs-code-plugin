import { randomUUID } from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git';
import { PRIORITIES, PRIORITY_DESCRIPTIONS, Priority, ReviewComment, ReviewStore } from './store';

class UiComment implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  contextValue = 'reviewComment';
  savedBody: string;
  timestamp?: Date;

  constructor(
    public readonly entryId: string,
    public body: string | vscode.MarkdownString,
    public author: vscode.CommentAuthorInformation,
    public label?: string
  ) {
    this.savedBody = typeof body === 'string' ? body : body.value;
  }
}

interface ManagedThread extends vscode.CommentThread {
  __threadId?: string;
}

export class CommentManager implements vscode.Disposable {
  private readonly controller: vscode.CommentController;
  private readonly threads = new Map<string, ManagedThread>();

  constructor(private readonly store: ReviewStore, private readonly wsRoot: string) {
    this.controller = vscode.comments.createCommentController('localCodeReview', 'Code Review');
    this.controller.options = {
      placeHolder: 'Write a review comment… (Markdown supported)',
      prompt: 'Code review'
    };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (document) => [
        new vscode.Range(0, 0, Math.max(document.lineCount - 1, 0), 0)
      ]
    };
  }

  dispose(): void {
    this.disposeThreads();
    this.controller.dispose();
  }

  private disposeThreads(): void {
    for (const thread of this.threads.values()) {
      thread.dispose();
    }
    this.threads.clear();
  }

  /** Recreate all comment threads from the store (e.g. on activation or reload). */
  rebuild(): void {
    this.disposeThreads();
    for (const [threadId, entries] of this.store.threads()) {
      this.materialize(threadId, entries);
    }
  }

  private materialize(threadId: string, entries: ReviewComment[]): ManagedThread {
    const sorted = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const first = sorted[0];
    const uri = vscode.Uri.file(path.join(this.wsRoot, ...first.file.split('/')));
    const range = new vscode.Range(first.startLine - 1, 0, first.endLine - 1, 0);
    const thread = this.controller.createCommentThread(
      uri,
      range,
      sorted.map((e) => this.toUi(e))
    ) as ManagedThread;
    thread.__threadId = threadId;
    thread.contextValue = 'reviewThread';
    thread.canReply = true;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    thread.label = this.threadLabel(sorted);
    thread.state = sorted.every((e) => e.resolved)
      ? vscode.CommentThreadState.Resolved
      : vscode.CommentThreadState.Unresolved;
    this.threads.set(threadId, thread);
    return thread;
  }

  private toUi(entry: ReviewComment): UiComment {
    const ui = new UiComment(entry.id, entry.body, { name: entry.author || 'me' }, entry.priority);
    ui.timestamp = new Date(entry.createdAt);
    return ui;
  }

  private threadLabel(entries: ReviewComment[]): string {
    const priorities = entries
      .map((e) => e.priority)
      .filter((p): p is Priority => Boolean(p))
      .sort();
    return priorities.length ? `Review · ${priorities[0]}` : 'Review';
  }

  private refreshThread(threadId: string): void {
    const thread = this.threads.get(threadId);
    if (!thread) {
      return;
    }
    const entries = this.store.byThread(threadId);
    if (!entries.length) {
      thread.dispose();
      this.threads.delete(threadId);
      return;
    }
    thread.comments = entries.map((e) => this.toUi(e));
    thread.label = this.threadLabel(entries);
    thread.state = entries.every((e) => e.resolved)
      ? vscode.CommentThreadState.Resolved
      : vscode.CommentThreadState.Unresolved;
  }

  private toRel(uri: vscode.Uri): string | undefined {
    if (uri.scheme !== 'file') {
      return undefined;
    }
    const rel = path.relative(this.wsRoot, uri.fsPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return undefined;
    }
    return rel.split(path.sep).join('/');
  }

  private gitInfo(): Promise<[string | undefined, string | undefined, string | undefined]> {
    return Promise.all([git.branch(this.wsRoot), git.commit(this.wsRoot), git.userName(this.wsRoot)]);
  }

  /** "Add Review Comment" button in the inline comment input (new thread or reply). */
  async createFromReply(reply: vscode.CommentReply): Promise<void> {
    const thread = reply.thread as ManagedThread;
    const relFile = this.toRel(thread.uri);
    if (!relFile) {
      vscode.window.showWarningMessage('Code Review: this file is outside the current workspace.');
      thread.dispose();
      return;
    }
    const range = thread.range ?? new vscode.Range(0, 0, 0, 0);
    const startLine = range.start.line + 1;
    const endLine = Math.max(range.end.line + 1, startLine);
    const doc = await vscode.workspace.openTextDocument(thread.uri);
    const endLine0 = Math.min(endLine - 1, doc.lineCount - 1);
    const selectedCode = doc.getText(
      new vscode.Range(startLine - 1, 0, endLine0, doc.lineAt(endLine0).text.length)
    );
    const [branch, commit, author] = await this.gitInfo();
    const threadId = thread.__threadId ?? randomUUID();
    await this.store.add({
      threadId,
      file: relFile,
      startLine,
      endLine,
      selectedCode,
      language: doc.languageId,
      body: reply.text,
      priority: undefined,
      author: author || 'me',
      branch,
      commit,
      resolved: false
    });
    if (!thread.__threadId) {
      thread.__threadId = threadId;
      thread.contextValue = 'reviewThread';
      thread.canReply = true;
      this.threads.set(threadId, thread);
    }
    this.refreshThread(threadId);
  }

  /** Palette / keybinding flow: input box + optional priority pick for the current selection. */
  async quickAdd(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('Open a file and select the code you want to comment on.');
      return;
    }
    const relFile = this.toRel(editor.document.uri);
    if (!relFile) {
      vscode.window.showWarningMessage('Code Review: this file is outside the current workspace.');
      return;
    }
    const selection = editor.selection;
    const startLine = selection.start.line;
    let endLine = selection.end.line;
    if (!selection.isEmpty && selection.end.character === 0 && endLine > startLine) {
      endLine--;
    }
    const where = `${relFile}:${startLine + 1}${endLine !== startLine ? `-${endLine + 1}` : ''}`;
    const body = await vscode.window.showInputBox({
      title: `Review comment — ${where}`,
      placeHolder: 'What should change, and why? (Markdown supported)',
      ignoreFocusOut: true
    });
    if (!body) {
      return;
    }
    const priority = await this.pickPriority(false);
    const doc = editor.document;
    const selectedCode = doc.getText(
      new vscode.Range(startLine, 0, endLine, doc.lineAt(endLine).text.length)
    );
    const [branch, commit, author] = await this.gitInfo();
    const entry = await this.store.add({
      threadId: randomUUID(),
      file: relFile,
      startLine: startLine + 1,
      endLine: endLine + 1,
      selectedCode,
      language: doc.languageId,
      body,
      priority,
      author: author || 'me',
      branch,
      commit,
      resolved: false
    });
    this.materialize(entry.threadId, [entry]);
    vscode.window.showInformationMessage(
      `Review comment added for ${where}${priority ? ` (${priority})` : ''}.`
    );
  }

  private async pickPriority(allowClear: boolean): Promise<Priority | undefined> {
    const items: vscode.QuickPickItem[] = PRIORITIES.map((p) => ({
      label: p,
      description: PRIORITY_DESCRIPTIONS[p]
    }));
    items.unshift({
      label: allowClear ? 'Clear priority' : 'No priority',
      description: allowClear ? 'Remove the priority from this comment' : 'Skip — you can set it later'
    });
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Priority (optional)',
      placeHolder: 'Esc to skip'
    });
    return pick && PRIORITIES.includes(pick.label as Priority)
      ? (pick.label as Priority)
      : undefined;
  }

  async setPriority(comment: UiComment): Promise<void> {
    const entry = this.store.get(comment.entryId);
    if (!entry) {
      return;
    }
    const priority = await this.pickPriority(true);
    await this.store.update(entry.id, { priority });
    this.refreshThread(entry.threadId);
  }

  startEdit(comment: UiComment): void {
    const entry = this.store.get(comment.entryId);
    if (!entry) {
      return;
    }
    const thread = this.threads.get(entry.threadId);
    if (!thread) {
      return;
    }
    thread.comments = thread.comments.map((c) => {
      if ((c as UiComment).entryId === comment.entryId) {
        c.mode = vscode.CommentMode.Editing;
      }
      return c;
    });
  }

  async saveEdit(comment: UiComment): Promise<void> {
    const entry = this.store.get(comment.entryId);
    if (!entry) {
      return;
    }
    const body = typeof comment.body === 'string' ? comment.body : comment.body.value;
    await this.store.update(entry.id, { body });
    this.refreshThread(entry.threadId);
  }

  cancelEdit(comment: UiComment): void {
    const entry = this.store.get(comment.entryId);
    if (!entry) {
      return;
    }
    this.refreshThread(entry.threadId);
  }

  async deleteComment(comment: UiComment): Promise<void> {
    const entry = this.store.get(comment.entryId);
    if (!entry) {
      return;
    }
    await this.store.remove(entry.id);
    this.refreshThread(entry.threadId);
  }

  async deleteThread(thread: ManagedThread): Promise<void> {
    if (thread.__threadId) {
      await this.store.removeThread(thread.__threadId);
      this.threads.delete(thread.__threadId);
    }
    thread.dispose();
  }

  async toggleResolved(thread: ManagedThread): Promise<void> {
    const threadId = thread.__threadId;
    if (!threadId) {
      return;
    }
    const entries = this.store.byThread(threadId);
    const resolved = !entries.every((e) => e.resolved);
    for (const entry of entries) {
      await this.store.update(entry.id, { resolved });
    }
    this.refreshThread(threadId);
  }

  async clearAll(): Promise<void> {
    const count = this.store.all().length;
    if (!count) {
      vscode.window.showInformationMessage('No review comments to delete.');
      return;
    }
    const confirmed = await vscode.window.showWarningMessage(
      `Delete all ${count} review comment(s)? This empties the review file.`,
      { modal: true },
      'Delete All'
    );
    if (confirmed !== 'Delete All') {
      return;
    }
    await this.store.clear();
    this.rebuild();
  }
}
