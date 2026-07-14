import * as vscode from 'vscode';
import { CommentManager } from './comments';
import { addSelectionToDraft, openDraft, syncDraftDocument } from './draft';
import { buildMarkdown, exportMarkdown } from './exportMd';
import { setGitHubToken, submitToGitHub } from './github';
import { SessionManager } from './session';
import { ReviewStore } from './store';

const ALL_COMMANDS = [
  'codeReview.addComment',
  'codeReview.addToDraft',
  'codeReview.openDraft',
  'codeReview.newReview',
  'codeReview.switchReview',
  'codeReview.exportMarkdown',
  'codeReview.copyForAI',
  'codeReview.submitToGitHub',
  'codeReview.setGitHubToken',
  'codeReview.openReviewFile',
  'codeReview.reload',
  'codeReview.clearAll',
  'codeReview.createThreadComment',
  'codeReview.setPriority',
  'codeReview.editComment',
  'codeReview.deleteComment',
  'codeReview.deleteThread',
  'codeReview.toggleResolved',
  'codeReview.saveEdit',
  'codeReview.cancelEdit'
];

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!wsRoot) {
    const needsWorkspace = () =>
      vscode.window.showErrorMessage('Code Review: open a folder or workspace first.');
    for (const id of ALL_COMMANDS) {
      context.subscriptions.push(vscode.commands.registerCommand(id, needsWorkspace));
    }
    return;
  }

  const store = new ReviewStore(wsRoot);
  const manager = new CommentManager(store, wsRoot);
  const session = new SessionManager(context, store, manager, wsRoot);
  await session.restore();
  context.subscriptions.push(manager);

  const register = (id: string, handler: (...args: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));

  // Prompts for a review name (default: branch + date) before commands that need one.
  const guarded =
    (handler: (...args: any[]) => any) =>
    async (...args: any[]) => {
      if (!(await session.ensureActive())) {
        return;
      }
      return handler(...args);
    };

  register('codeReview.newReview', () => session.newReview());
  register('codeReview.switchReview', () => session.switchReview());
  // Hidden helper for scripting/tests: activate a review by name without the prompt.
  register('codeReview._setActiveReview', (name: string) => session.setActive(name));

  register('codeReview.addComment', guarded(() => manager.quickAdd()));
  register('codeReview.addToDraft', guarded(() => addSelectionToDraft(store, wsRoot)));
  register('codeReview.openDraft', guarded(() => openDraft(store)));
  register(
    'codeReview.createThreadComment',
    guarded((reply: vscode.CommentReply) => manager.createFromReply(reply))
  );
  register('codeReview.setPriority', (comment) => manager.setPriority(comment));
  register('codeReview.editComment', (comment) => manager.startEdit(comment));
  register('codeReview.saveEdit', (comment) => manager.saveEdit(comment));
  register('codeReview.cancelEdit', (comment) => manager.cancelEdit(comment));
  register('codeReview.deleteComment', (comment) => manager.deleteComment(comment));
  register('codeReview.deleteThread', (thread) => manager.deleteThread(thread));
  register('codeReview.toggleResolved', (thread) => manager.toggleResolved(thread));
  register('codeReview.clearAll', guarded(() => manager.clearAll()));

  // Export works on the files in the reviews folder, so it needs no active review.
  register('codeReview.exportMarkdown', () => exportMarkdown(store, wsRoot));
  register(
    'codeReview.copyForAI',
    guarded(async () => {
      if (!store.all().length) {
        vscode.window.showInformationMessage('No review comments to copy yet.');
        return;
      }
      await vscode.env.clipboard.writeText(await buildMarkdown(store, wsRoot));
      vscode.window.showInformationMessage(
        `Copied ${store.all().length} review comment(s) to the clipboard as Markdown.`
      );
    })
  );

  register('codeReview.openReviewFile', guarded(() => store.openInEditor()));
  register(
    'codeReview.reload',
    guarded(async () => {
      await store.load();
      manager.rebuild();
      vscode.window.showInformationMessage('Review comments reloaded from file.');
    })
  );

  register('codeReview.submitToGitHub', guarded(() => submitToGitHub(context, store, wsRoot)));
  register('codeReview.setGitHubToken', () => setGitHubToken(context));

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (e.affectsConfiguration('codeReview.reviewsFolder')) {
        await store.load();
        manager.rebuild();
      }
    }),
    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      if (!store.reviewName) {
        return;
      }
      if (doc.uri.fsPath === store.draftPath) {
        await syncDraftDocument(doc, store, manager, wsRoot);
      } else if (doc.uri.fsPath === store.filePath) {
        // The JSON store was edited by hand (or by an AI) — pick up the changes.
        await store.load();
        manager.rebuild();
      }
    })
  );
}

export function deactivate(): void {}
