import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

suite('Local Code Review', () => {
  const wsRoot = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const reviewDir = path.join(wsRoot, '.code-review');

  suiteSetup(async () => {
    fs.rmSync(reviewDir, { recursive: true, force: true });
    fs.mkdirSync(reviewDir, { recursive: true });
    fs.writeFileSync(
      path.join(reviewDir, 'test-review.json'),
      JSON.stringify(
        {
          version: 1,
          updatedAt: '',
          comments: [
            {
              id: '11111111-1111-1111-1111-111111111111',
              threadId: '22222222-2222-2222-2222-222222222222',
              file: 'src/app.js',
              startLine: 2,
              endLine: 3,
              selectedCode: '  const total = a + b;\n  return total;',
              language: 'javascript',
              body: 'Consider handling non-numeric input',
              priority: 'P1',
              author: 'tester',
              branch: 'feature/test',
              commit: 'abc1234',
              createdAt: '2026-07-14T00:00:00.000Z',
              resolved: false
            }
          ]
        },
        null,
        2
      )
    );
    const ext = vscode.extensions.getExtension('aryanshrivastava.local-code-review');
    assert.ok(ext, 'extension not found');
    await ext.activate();
    await vscode.commands.executeCommand('codeReview._setActiveReview', 'test-review');
  });

  test('all palette commands are registered', async () => {
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      'codeReview.newReview',
      'codeReview.switchReview',
      'codeReview.addComment',
      'codeReview.exportMarkdown',
      'codeReview.copyForAI',
      'codeReview.submitToGitHub',
      'codeReview.setGitHubToken',
      'codeReview.openReviewFile',
      'codeReview.reload',
      'codeReview.clearAll'
    ]) {
      assert.ok(commands.includes(id), `missing command: ${id}`);
    }
  });

  test('export produces human-readable markdown', async () => {
    await vscode.commands.executeCommand('codeReview.exportMarkdown');
    const exported = path.join(reviewDir, 'test-review.md');
    assert.ok(fs.existsSync(exported), 'review.md was not written');
    const md = fs.readFileSync(exported, 'utf8');
    assert.match(md, /# Code Review/);
    assert.match(md, /## `src\/app\.js`/);
    assert.match(md, /Lines 2–3 · \*\*P1\*\*/);
    assert.match(md, /```javascript/);
    assert.match(md, /const total = a \+ b;/);
    assert.match(md, /\*\*tester:\*\* Consider handling non-numeric input/);
    assert.match(md, /P1 × 1/);
  });

  test('copy for AI puts markdown on the clipboard', async () => {
    await vscode.commands.executeCommand('codeReview.copyForAI');
    const clip = await vscode.env.clipboard.readText();
    assert.match(clip, /# Code Review/);
    assert.match(clip, /Consider handling non-numeric input/);
  });

  test('draft flow: selection → draft file → save → synced comment', async () => {
    const appDoc = await vscode.workspace.openTextDocument(path.join(wsRoot, 'src', 'app.js'));
    const editor = await vscode.window.showTextDocument(appDoc, { viewColumn: vscode.ViewColumn.One });
    editor.selection = new vscode.Selection(1, 0, 2, 15);
    await vscode.commands.executeCommand('codeReview.addToDraft');

    const draftFile = path.join(reviewDir, 'test-review.draft.md');
    assert.ok(fs.existsSync(draftFile), 'draft.md was not created');

    const draftEditor = vscode.window.activeTextEditor!;
    assert.strictEqual(draftEditor.document.uri.fsPath, draftFile, 'draft not focused');
    assert.match(
      draftEditor.document.getText(),
      /## src\/app\.js:2-3 <!-- review:[\w-]+ -->/,
      'draft block header missing from buffer'
    );
    await draftEditor.edit((eb) =>
      eb.insert(
        new vscode.Position(draftEditor.document.lineCount - 1, 0),
        'Needs input validation\n'
      )
    );
    await draftEditor.document.save();

    const synced = await waitFor(() => {
      const json = JSON.parse(
        fs.readFileSync(path.join(reviewDir, 'test-review.json'), 'utf8')
      );
      return json.comments.find((c: any) => c.body === 'Needs input validation');
    });
    assert.ok(synced, 'draft comment did not sync into review.json');
    assert.strictEqual(synced.file, 'src/app.js');
    assert.strictEqual(synced.startLine, 2);
    assert.strictEqual(synced.endLine, 3);
    assert.match(synced.selectedCode, /const total = a \+ b;/);
  });
});

async function waitFor<T>(probe: () => T | undefined, ms = 5000): Promise<T | undefined> {
  const started = Date.now();
  for (;;) {
    const result = probe();
    if (result || Date.now() - started > ms) {
      return result;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
