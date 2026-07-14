import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

export type Priority = 'P0' | 'P1' | 'P2' | 'P3';
export const PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];

export const PRIORITY_DESCRIPTIONS: Record<Priority, string> = {
  P0: 'Blocker — must fix before merge',
  P1: 'Important — should fix',
  P2: 'Nice to fix',
  P3: 'Nit — optional'
};

export interface ReviewComment {
  id: string;
  /** Comments with the same threadId render as one conversation thread. */
  threadId: string;
  /** Path relative to the workspace root, POSIX separators. */
  file: string;
  /** 1-based, inclusive. */
  startLine: number;
  /** 1-based, inclusive. */
  endLine: number;
  selectedCode: string;
  language?: string;
  body: string;
  priority?: Priority;
  author: string;
  branch?: string;
  commit?: string;
  createdAt: string;
  resolved: boolean;
}

export type NewComment = Omit<ReviewComment, 'id' | 'createdAt'>;

interface ReviewFile {
  version: 1;
  updatedAt: string;
  comments: ReviewComment[];
}

function emptyFile(): ReviewFile {
  return { version: 1, updatedAt: '', comments: [] };
}

export class ReviewStore {
  private data: ReviewFile = emptyFile();
  private name: string | undefined;

  constructor(private readonly wsRoot: string) {}

  /** The active review's name, e.g. "feature-pricing-2026-07-14". Undefined until one is started. */
  get reviewName(): string | undefined {
    return this.name;
  }

  setReview(name: string): void {
    this.name = name;
    this.data = emptyFile();
  }

  get reviewsFolder(): string {
    const configured =
      vscode.workspace.getConfiguration('codeReview').get<string>('reviewsFolder') ||
      '.code-review';
    return this.resolvePath(configured);
  }

  private requireName(): string {
    if (!this.name) {
      throw new Error('Code Review: no active review — run "Code Review: Start New Review".');
    }
    return this.name;
  }

  get filePath(): string {
    return path.join(this.reviewsFolder, `${this.requireName()}.json`);
  }

  get draftPath(): string {
    return path.join(this.reviewsFolder, `${this.requireName()}.draft.md`);
  }

  resolvePath(p: string): string {
    if (p.startsWith('~')) {
      p = path.join(os.homedir(), p.slice(1));
    }
    return path.isAbsolute(p) ? p : path.join(this.wsRoot, p);
  }

  async load(): Promise<void> {
    if (!this.name) {
      this.data = emptyFile();
      return;
    }
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.data = Array.isArray(raw?.comments) ? { ...emptyFile(), ...raw } : emptyFile();
    } catch {
      this.data = emptyFile();
    }
  }

  private async save(): Promise<void> {
    this.data.updatedAt = new Date().toISOString();
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
  }

  async ensureFile(): Promise<void> {
    try {
      await fs.access(this.filePath);
    } catch {
      await this.save();
    }
  }

  all(): ReviewComment[] {
    return [...this.data.comments];
  }

  get(id: string): ReviewComment | undefined {
    return this.data.comments.find((c) => c.id === id);
  }

  byThread(threadId: string): ReviewComment[] {
    return this.data.comments.filter((c) => c.threadId === threadId);
  }

  threads(): Map<string, ReviewComment[]> {
    const map = new Map<string, ReviewComment[]>();
    for (const c of this.data.comments) {
      const list = map.get(c.threadId);
      if (list) {
        list.push(c);
      } else {
        map.set(c.threadId, [c]);
      }
    }
    return map;
  }

  async add(input: NewComment & { id?: string }): Promise<ReviewComment> {
    const { id, ...rest } = input;
    const entry: ReviewComment = {
      id: id ?? randomUUID(),
      createdAt: new Date().toISOString(),
      ...rest
    };
    this.data.comments.push(entry);
    await this.save();
    return entry;
  }

  async update(id: string, patch: Partial<ReviewComment>): Promise<void> {
    const existing = this.get(id);
    if (!existing) {
      return;
    }
    Object.assign(existing, patch);
    await this.save();
  }

  async remove(id: string): Promise<void> {
    this.data.comments = this.data.comments.filter((c) => c.id !== id);
    await this.save();
  }

  async removeThread(threadId: string): Promise<void> {
    this.data.comments = this.data.comments.filter((c) => c.threadId !== threadId);
    await this.save();
  }

  async clear(): Promise<void> {
    this.data.comments = [];
    await this.save();
  }

  async openInEditor(): Promise<void> {
    await this.ensureFile();
    const doc = await vscode.workspace.openTextDocument(this.filePath);
    await vscode.window.showTextDocument(doc);
  }
}
