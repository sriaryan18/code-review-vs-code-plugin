import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git';
import { PRIORITIES, ReviewComment, ReviewStore } from './store';

function maxBacktickRun(text: string): number {
  let max = 0;
  for (const match of text.matchAll(/`+/g)) {
    max = Math.max(max, match[0].length);
  }
  return max;
}

export function makeFence(snippet: string): string {
  return '`'.repeat(Math.max(3, maxBacktickRun(snippet) + 1));
}

function codeFence(snippet: string, language: string | undefined, lines: string[]): void {
  const fence = makeFence(snippet);
  lines.push(fence + (language ?? ''), snippet.replace(/\n$/, ''), fence, '');
}

export function buildMarkdown(store: ReviewStore, wsRoot: string): Promise<string> {
  return buildMarkdownFromComments(store.all(), wsRoot);
}

export async function buildMarkdownFromComments(
  comments: ReviewComment[],
  wsRoot: string
): Promise<string> {
  // Prefer the branch/commit captured on the comments themselves — when exporting an
  // older review, the currently checked-out branch is the wrong metadata.
  const byDate = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latest = byDate[byDate.length - 1];
  const branch = latest?.branch ?? (await git.branch(wsRoot));
  const commit = latest?.commit ?? (await git.commit(wsRoot));
  const openCount = comments.filter((c) => !c.resolved).length;

  const counts: Record<string, number> = {};
  for (const c of comments) {
    const key = c.priority ?? 'unset';
    counts[key] = (counts[key] ?? 0) + 1;
  }

  const lines: string[] = ['# Code Review', ''];
  lines.push(`- **Generated:** ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  if (branch) {
    lines.push(`- **Branch:** \`${branch}\``);
  }
  if (commit) {
    lines.push(`- **Commit:** \`${commit}\``);
  }
  lines.push(
    `- **Comments:** ${comments.length} total · ${openCount} open · ${comments.length - openCount} resolved`
  );
  const priorityKeys = [...PRIORITIES, 'unset'].filter((k) => counts[k]);
  if (priorityKeys.length) {
    lines.push(`- **Priorities:** ${priorityKeys.map((k) => `${k} × ${counts[k]}`).join(' · ')}`);
  }
  lines.push('');

  const threadMap = new Map<string, ReviewComment[]>();
  for (const c of comments) {
    const list = threadMap.get(c.threadId);
    if (list) {
      list.push(c);
    } else {
      threadMap.set(c.threadId, [c]);
    }
  }
  const threads: ReviewComment[][] = [...threadMap.values()].map((entries) =>
    [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  );
  threads.sort(
    (a, b) => a[0].file.localeCompare(b[0].file) || a[0].startLine - b[0].startLine
  );

  let currentFile = '';
  for (const entries of threads) {
    const first = entries[0];
    if (first.file !== currentFile) {
      currentFile = first.file;
      lines.push(`## \`${first.file}\``, '');
    }
    const location =
      first.startLine === first.endLine
        ? `Line ${first.startLine}`
        : `Lines ${first.startLine}–${first.endLine}`;
    const priority = entries.map((e) => e.priority).find(Boolean);
    const resolved = entries.every((e) => e.resolved) ? ' · ✅ resolved' : '';
    lines.push(`### ${location}${priority ? ` · **${priority}**` : ''}${resolved}`, '');
    if (first.selectedCode.trim()) {
      codeFence(first.selectedCode, first.language, lines);
    }
    for (const entry of entries) {
      lines.push(`**${entry.author}:** ${entry.body}`, '');
    }
    const meta = [
      first.branch && `\`${first.branch}\``,
      first.commit && `\`${first.commit}\``,
      first.createdAt.slice(0, 10)
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(`<sub>${meta}</sub>`, '');
  }

  return lines.join('\n');
}

async function readReviewComments(
  folder: string,
  name: string
): Promise<ReviewComment[] | undefined> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(folder, `${name}.json`), 'utf8'));
    return Array.isArray(raw?.comments) ? (raw.comments as ReviewComment[]) : [];
  } catch {
    return undefined;
  }
}

export async function exportMarkdown(store: ReviewStore, wsRoot: string): Promise<void> {
  const folder = store.reviewsFolder;
  let names: string[] = [];
  try {
    names = (await fs.readdir(folder))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length))
      .sort();
  } catch {
    // reviews folder doesn't exist yet
  }
  if (!names.length) {
    vscode.window.showInformationMessage(`No reviews found in ${folder}.`);
    return;
  }

  let name: string;
  if (names.length === 1) {
    name = names[0];
  } else {
    const active = store.reviewName;
    const ordered =
      active && names.includes(active) ? [active, ...names.filter((n) => n !== active)] : names;
    const pick = await vscode.window.showQuickPick(
      ordered.map((n) => ({ label: n, description: n === active ? 'active' : undefined })),
      { title: 'Export review as Markdown', placeHolder: 'Choose which review to export' }
    );
    if (!pick) {
      return;
    }
    name = pick.label;
  }

  const comments =
    name === store.reviewName ? store.all() : await readReviewComments(folder, name);
  if (!comments) {
    vscode.window.showErrorMessage(`Could not read ${name}.json — is it valid JSON?`);
    return;
  }
  if (!comments.length) {
    vscode.window.showInformationMessage(`Review "${name}" has no comments yet.`);
    return;
  }

  const target = path.join(folder, `${name}.md`);
  const markdown = await buildMarkdownFromComments(comments, wsRoot);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(target, markdown, 'utf8'); // replaces any previous export
  const doc = await vscode.workspace.openTextDocument(target);
  await vscode.window.showTextDocument(doc);
  vscode.window.showInformationMessage(
    `Exported ${comments.length} comment(s) from "${name}" to ${target}`
  );
}
