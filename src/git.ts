import { execFile } from 'child_process';

function run(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd }, (err, stdout) => {
      resolve(err ? undefined : stdout.trim() || undefined);
    });
  });
}

export function branch(cwd: string): Promise<string | undefined> {
  return run(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

export function commit(cwd: string): Promise<string | undefined> {
  return run(cwd, ['rev-parse', '--short', 'HEAD']);
}

export function userName(cwd: string): Promise<string | undefined> {
  return run(cwd, ['config', 'user.name']);
}

export function repoRoot(cwd: string): Promise<string | undefined> {
  return run(cwd, ['rev-parse', '--show-toplevel']);
}

export function originUrl(cwd: string): Promise<string | undefined> {
  return run(cwd, ['remote', 'get-url', 'origin']);
}
