import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { CommentManager } from './comments';
import { makeFence } from './exportMd';
import * as git from './git';
import { Priority, ReviewStore } from './store';

const DRAFT_HEADER = `# Review Draft

Send a selection here with Cmd+Alt+D (Code Review: Add Selection to Review Draft).
Type your comment in the blank space under a block, then save this file — the comment
syncs into the review automatically. Optional priority: add [P0]–[P3] on the ## line,
before the marker, e.g. \`## src/app.ts:12-14 [P1] <!-- review:… -->\`.
Do not edit the <!-- review:… --> markers. Deleting a block here does NOT delete the
comment — use the inline thread UI or the JSON file for that.

`;

const HEADER_RE =
  /^##\s+(.+?):(\d+)(?:-(\d+))?(?:\s+\[(P[0-3])\])?\s*<!--\s*review:([\w-]+)\s*-->\s*$/;
const FENCE_RE = /^(`{3,})(\S*)\s*$/;

async function ensureDraftFile(target: string): Promise<void> {
  try {
    await fs.access(target);
  } catch {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, DRAFT_HEADER, 'utf8');
  }
}

export async function openDraft(store: ReviewStore): Promise<void> {
  const target = store.draftPath;
  await ensureDraftFile(target);
  const doc = await vscode.workspace.openTextDocument(target);
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
}

function toRel(wsRoot: string, uri: vscode.Uri): string | undefined {
  if (uri.scheme !== 'file') {
    return undefined;
  }
  const rel = path.relative(wsRoot, uri.fsPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return undefined;
  }
  return rel.split(path.sep).join('/');
}

/** Append the current selection as a draft block and focus the draft file beside. */
export async function addSelectionToDraft(store: ReviewStore, wsRoot: string): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Open a file and select the code you want to comment on.');
    return;
  }
  const target = store.draftPath;
  if (editor.document.uri.fsPath === target) {
    vscode.window.showWarningMessage('Select code in a source file, not in the draft itself.');
    return;
  }
  const relFile = toRel(wsRoot, editor.document.uri);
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
  const doc = editor.document;
  const snippet = doc.getText(
    new vscode.Range(startLine, 0, endLine, doc.lineAt(endLine).text.length)
  );
  const fence = makeFence(snippet);
  const location = `${relFile}:${startLine + 1}${endLine !== startLine ? `-${endLine + 1}` : ''}`;
  const block = `## ${location} <!-- review:${randomUUID()} -->\n\n${fence}${doc.languageId}\n${snippet}\n${fence}\n\n`;

  await ensureDraftFile(target);
  const draftDoc = await vscode.workspace.openTextDocument(target);
  const text = draftDoc.getText();
  const separator = text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  const edit = new vscode.WorkspaceEdit();
  edit.insert(draftDoc.uri, draftDoc.positionAt(text.length), separator + block);
  await vscode.workspace.applyEdit(edit);

  const shown = await vscode.window.showTextDocument(draftDoc, {
    viewColumn: vscode.ViewColumn.Beside,
    preview: false
  });
  const cursor = new vscode.Position(Math.max(draftDoc.lineCount - 1, 0), 0);
  shown.selection = new vscode.Selection(cursor, cursor);
  shown.revealRange(new vscode.Range(cursor, cursor), vscode.TextEditorRevealType.InCenter);
}

interface DraftBlock {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  priority?: Priority;
  language?: string;
  code: string;
  body: string;
}

export function parseDraft(text: string): DraftBlock[] {
  const lines = text.split('\n');
  const headerIndexes: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (HEADER_RE.test(lines[i])) {
      headerIndexes.push(i);
    }
  }
  const blocks: DraftBlock[] = [];
  for (let h = 0; h < headerIndexes.length; h++) {
    const start = headerIndexes[h];
    const end = h + 1 < headerIndexes.length ? headerIndexes[h + 1] : lines.length;
    const match = lines[start].match(HEADER_RE)!;
    const [, file, startStr, endStr, priority, id] = match;

    let code = '';
    let language: string | undefined;
    let bodyStart = start + 1;
    let i = start + 1;
    while (i < end && !FENCE_RE.test(lines[i])) {
      i++;
    }
    if (i < end) {
      const fenceMatch = lines[i].match(FENCE_RE)!;
      const fence = fenceMatch[1];
      language = fenceMatch[2] || undefined;
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < end && lines[j].trim() !== fence) {
        codeLines.push(lines[j]);
        j++;
      }
      code = codeLines.join('\n');
      bodyStart = Math.min(j + 1, end);
    }
    const body = lines.slice(bodyStart, end).join('\n').trim();
    blocks.push({
      id,
      file,
      startLine: Number(startStr),
      endLine: endStr ? Number(endStr) : Number(startStr),
      priority: (priority as Priority) || undefined,
      language,
      code,
      body
    });
  }
  return blocks;
}

/** Called when the draft file is saved: upsert every block that has a comment body. */
export async function syncDraftDocument(
  doc: vscode.TextDocument,
  store: ReviewStore,
  manager: CommentManager,
  wsRoot: string
): Promise<void> {
  const blocks = parseDraft(doc.getText());
  let created = 0;
  let updated = 0;
  let gitInfo: [string | undefined, string | undefined, string | undefined] | undefined;

  for (const block of blocks) {
    if (!block.body) {
      continue;
    }
    const existing = store.get(block.id);
    if (existing) {
      if (existing.body !== block.body || existing.priority !== block.priority) {
        await store.update(block.id, { body: block.body, priority: block.priority });
        updated++;
      }
    } else {
      gitInfo ??= await Promise.all([
        git.branch(wsRoot),
        git.commit(wsRoot),
        git.userName(wsRoot)
      ]);
      await store.add({
        id: block.id,
        threadId: randomUUID(),
        file: block.file,
        startLine: block.startLine,
        endLine: block.endLine,
        selectedCode: block.code,
        language: block.language,
        body: block.body,
        priority: block.priority,
        author: gitInfo[2] || 'me',
        branch: gitInfo[0],
        commit: gitInfo[1],
        resolved: false
      });
      created++;
    }
  }

  if (created || updated) {
    manager.rebuild();
    vscode.window.setStatusBarMessage(
      `Code Review: ${created} comment(s) added, ${updated} updated from draft`,
      4000
    );
  }
}
