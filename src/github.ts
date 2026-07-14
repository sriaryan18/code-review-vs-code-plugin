import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git';
import { ReviewComment, ReviewStore } from './store';

const TOKEN_KEY = 'codeReview.githubToken';

let channel: vscode.OutputChannel | undefined;

function out(): vscode.OutputChannel {
  channel ??= vscode.window.createOutputChannel('Code Review');
  return channel;
}

interface GhResponse {
  ok: boolean;
  status: number;
  json: any;
  text: string;
}

async function gh(token: string, method: string, apiPath: string, body?: unknown): Promise<GhResponse> {
  const res = await fetch('https://api.github.com' + apiPath, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'local-code-review-vscode'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { ok: res.ok, status: res.status, json, text };
}

export function parseRemote(url: string): { owner: string; repo: string } | undefined {
  const match = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return match ? { owner: match[1], repo: match[2] } : undefined;
}

export async function setGitHubToken(context: vscode.ExtensionContext): Promise<void> {
  const value = await vscode.window.showInputBox({
    title: 'GitHub personal access token',
    prompt:
      'Classic PAT with "repo" scope, or fine-grained token with Pull requests read/write. Leave empty to clear the stored token.',
    password: true,
    ignoreFocusOut: true
  });
  if (value === undefined) {
    return;
  }
  if (value === '') {
    await context.secrets.delete(TOKEN_KEY);
    vscode.window.showInformationMessage('GitHub token cleared.');
  } else {
    await context.secrets.store(TOKEN_KEY, value.trim());
    vscode.window.showInformationMessage('GitHub token saved securely.');
  }
}

async function getToken(context: vscode.ExtensionContext): Promise<string | undefined> {
  let token = await context.secrets.get(TOKEN_KEY);
  if (!token) {
    await setGitHubToken(context);
    token = await context.secrets.get(TOKEN_KEY);
  }
  return token;
}

async function findPullRequest(
  token: string,
  owner: string,
  repo: string,
  branch: string | undefined
): Promise<any | undefined> {
  if (branch && branch !== 'HEAD') {
    const res = await gh(
      token,
      'GET',
      `/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`
    );
    if (res.status === 401) {
      vscode.window.showErrorMessage(
        'GitHub rejected the token (401). Run "Code Review: Set GitHub Token" to update it.'
      );
      return undefined;
    }
    if (res.ok && Array.isArray(res.json)) {
      if (res.json.length === 1) {
        return res.json[0];
      }
      if (res.json.length > 1) {
        const pick = await vscode.window.showQuickPick(
          res.json.map((pr: any) => ({ label: `#${pr.number}`, description: pr.title, pr })),
          { title: 'Multiple open PRs for this branch — pick one' }
        );
        return pick?.pr;
      }
    }
  }
  const input = await vscode.window.showInputBox({
    title: `PR number in ${owner}/${repo}`,
    prompt: branch
      ? `No open PR auto-detected for branch "${branch}". Enter the PR number to comment on.`
      : 'Enter the PR number to comment on.',
    validateInput: (v) => (/^\d+$/.test(v.trim()) ? undefined : 'Enter a PR number, e.g. 42')
  });
  if (!input) {
    return undefined;
  }
  const res = await gh(token, 'GET', `/repos/${owner}/${repo}/pulls/${input.trim()}`);
  if (!res.ok) {
    vscode.window.showErrorMessage(
      `Could not load PR #${input.trim()} (HTTP ${res.status}): ${res.json?.message ?? res.text}`
    );
    return undefined;
  }
  return res.json;
}

function commentBody(comment: ReviewComment): string {
  return (comment.priority ? `**[${comment.priority}]** ` : '') + comment.body;
}

export async function submitToGitHub(
  context: vscode.ExtensionContext,
  store: ReviewStore,
  wsRoot: string
): Promise<void> {
  const open = store.all().filter((c) => !c.resolved);
  if (!open.length) {
    vscode.window.showInformationMessage('No open (unresolved) review comments to submit.');
    return;
  }

  const token = await getToken(context);
  if (!token) {
    return;
  }

  const repoRoot = (await git.repoRoot(wsRoot)) ?? wsRoot;
  const origin = await git.originUrl(repoRoot);
  const remote = origin && parseRemote(origin);
  if (!remote) {
    vscode.window.showErrorMessage(
      'Could not detect a GitHub repository from the "origin" remote of this workspace.'
    );
    return;
  }
  const { owner, repo } = remote;

  const branch = await git.branch(repoRoot);
  const pr = await findPullRequest(token, owner, repo, branch);
  if (!pr) {
    return;
  }

  const confirmed = await vscode.window.showInformationMessage(
    `Submit ${open.length} comment(s) to ${owner}/${repo} PR #${pr.number} — “${pr.title}”?`,
    { modal: true },
    'Submit'
  );
  if (confirmed !== 'Submit') {
    return;
  }

  const toRepoPath = (c: ReviewComment): string => {
    const abs = path.join(wsRoot, ...c.file.split('/'));
    return path.relative(repoRoot, abs).split(path.sep).join('/');
  };
  const payload = open.map((c) => {
    const item: any = { path: toRepoPath(c), line: c.endLine, side: 'RIGHT', body: commentBody(c) };
    if (c.endLine > c.startLine) {
      item.start_line = c.startLine;
      item.start_side = 'RIGHT';
    }
    return item;
  });

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Submitting review to PR #${pr.number}…` },
    async () => {
      const batch = await gh(token, 'POST', `/repos/${owner}/${repo}/pulls/${pr.number}/reviews`, {
        event: 'COMMENT',
        body: `Review submitted from Local Code Review (${open.length} comment${open.length === 1 ? '' : 's'}).`,
        comments: payload
      });
      if (batch.ok) {
        const action = await vscode.window.showInformationMessage(
          `Submitted ${open.length} comment(s) to PR #${pr.number}.`,
          'Open PR'
        );
        if (action === 'Open PR') {
          vscode.env.openExternal(vscode.Uri.parse(pr.html_url));
        }
        return;
      }

      // Batch reviews fail atomically (usually a line outside the PR diff) — retry one by one
      // so valid comments still land, and report the rest.
      out().appendLine(`Batch review failed (HTTP ${batch.status}): ${batch.text}`);
      let posted = 0;
      const failed: ReviewComment[] = [];
      for (const [index, comment] of open.entries()) {
        const single = await gh(token, 'POST', `/repos/${owner}/${repo}/pulls/${pr.number}/comments`, {
          ...payload[index],
          commit_id: pr.head.sha
        });
        if (single.ok) {
          posted++;
        } else {
          failed.push(comment);
          out().appendLine(
            `✗ ${payload[index].path}:${comment.startLine}-${comment.endLine} → HTTP ${single.status} ${
              single.json?.message ?? single.text
            }`
          );
        }
      }
      if (!failed.length) {
        const action = await vscode.window.showInformationMessage(
          `Submitted ${posted} comment(s) to PR #${pr.number}.`,
          'Open PR'
        );
        if (action === 'Open PR') {
          vscode.env.openExternal(vscode.Uri.parse(pr.html_url));
        }
        return;
      }
      const action = await vscode.window.showWarningMessage(
        `Posted ${posted} comment(s); ${failed.length} failed — usually because the line is not part of the PR diff. See the "Code Review" output for details.`,
        'Show Output',
        'Open PR'
      );
      if (action === 'Show Output') {
        out().show();
      } else if (action === 'Open PR') {
        vscode.env.openExternal(vscode.Uri.parse(pr.html_url));
      }
    }
  );
}
