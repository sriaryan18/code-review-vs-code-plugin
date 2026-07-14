# Local Code Review

Review pull requests **from your local checkout** instead of the GitHub diff view. Check out the PR branch, run the code, and drop review comments right in the editor — they're saved to a file you control, exportable as clean Markdown, and submittable to the GitHub PR at the exact files and lines.

## Why

Most PR review time goes to pulling the branch and running things locally anyway — but then you have to context-switch back to the browser to write comments. This extension keeps the whole loop in VS Code.

## Features

- **Three ways to add comments**
  - **Inline threads** — hover any line (or select a range) and click the `+` in the gutter, exactly like commenting on GitHub. Threads stay visible in the editor and in the built-in **Comments** panel (`View → Open View… → Comments`).
  - **Quick command** — select code, press `Cmd+Alt+R` (`Ctrl+Alt+R` on Windows/Linux) or run **Code Review: Add Comment for Selection** from the command palette.
  - **Draft file** — select code and press `Cmd+Alt+D`: the selection (file, lines, snippet) is appended as a block to a Markdown draft file that opens in a split editor, with the cursor ready under the block. Type your comment there in free-form Markdown; when you **save the draft**, every block that has text under it becomes (or updates) a review comment. Add `[P0]`–`[P3]` on a block's `##` line to set priority. Great for writing several comments in one flow without leaving the keyboard.
- **Named reviews, one folder** — every review is a named session (default name: `branch-date`, e.g. `feature-pricing-2026-07-14`, editable when prompted). Each produces `<name>.json`, `<name>.draft.md`, and `<name>.md` in the configured reviews folder, so reviews of different branches live side by side. The active review shows in the **status bar** (click it to switch or start another); it's remembered per workspace across restarts.
- **Everything captured automatically** — file path, line range, the selected code snippet, language, git branch, commit, author, and timestamp.
- **Optional P0–P3 priority** per comment (P0 blocker → P3 nit). Skip it with `Esc`; set or change it later from the tag icon on any comment.
- **File-backed** — comments live in a JSON file per review. Human-diffable, AI-friendly, safe to commit or gitignore as you prefer. Edit it by hand and save — the inline threads reload automatically.
- **Markdown export** — one command produces a readable review document grouped by file, with code snippets, priorities, and metadata.
- **Submit to GitHub PR** — posts your comments to the right files/lines on the PR for the current branch (auto-detected, or enter a PR number).
- **AI hand-off** — **Copy Review to Clipboard** puts the whole review on your clipboard as Markdown, ready to paste into an AI chat; or point the AI at the JSON file directly.
- **Resolve / reply / edit / delete** — threads support replies, a resolved state, editing, and deletion. Resolved comments are excluded from GitHub submission.

## Quick start

1. Check out the branch you're reviewing and open the repo in VS Code.
2. Add your first comment — you'll be prompted once for a review name, prefilled with `branch-date` (or start one explicitly with **Code Review: Start New Review**). Reviewing another branch later? **Code Review: Switch Review** (or click the review name in the status bar).
3. Read the code. When something needs a comment:
   - select the lines → `Cmd+Alt+R` → type the comment → optionally pick a priority, **or**
   - click the `+` in the gutter and use the inline thread UI, **or**
   - select the lines → `Cmd+Alt+D` → write the comment in the draft file.
4. When you're done:
   - **Code Review: Export as Markdown** for a human-readable document, and/or
   - **Code Review: Submit Comments to GitHub PR** to post them on the PR, and/or
   - **Code Review: Copy Review to Clipboard (Markdown)** to hand the review to an AI.

## Commands

| Command | What it does |
| --- | --- |
| `Code Review: Start New Review` | Start a named review (default name: `branch-date`) — creates `<name>.json` in the reviews folder |
| `Code Review: Switch Review` | Pick another existing review or start a new one (also: click the status bar item) |
| `Code Review: Add Comment for Selection` | Quick flow: input box + optional priority for the selected lines (`Cmd+Alt+R`) |
| `Code Review: Add Selection to Review Draft` | Append the selection as a block to the draft file and focus it in a split (`Cmd+Alt+D`) |
| `Code Review: Open Review Draft File` | Open (creating if needed) the draft file in a split editor |
| `Code Review: Export as Markdown` | Pick any review in the reviews folder (active one preselected; picker skipped if there's only one) and write `<name>.md` next to its JSON, replacing any previous export |
| `Code Review: Copy Review to Clipboard (Markdown)` | Same document, straight to the clipboard (for AI or pasting anywhere) |
| `Code Review: Submit Comments to GitHub PR` | Post all unresolved comments to the PR at their files/lines |
| `Code Review: Set GitHub Token` | Store/replace/clear your GitHub token (kept in VS Code secret storage) |
| `Code Review: Open Review File (JSON)` | Open the underlying JSON store |
| `Code Review: Reload Comments from File` | Re-read the JSON (after you or an AI edited it outside VS Code) |
| `Code Review: Delete All Comments` | Clear the review (asks for confirmation) |

Per-comment actions (tag = set priority, pencil = edit, trash = delete) appear on hover in each comment; the thread header has resolve (✓) and delete-thread buttons.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `codeReview.reviewsFolder` | `.code-review` | Folder where review files are created: `<name>.json`, `<name>.draft.md`, `<name>.md` per review. Relative to the workspace root; absolute paths and `~` work too. |

To change it: **Settings (`Cmd+,`) → search "Code Review"**, or add to `settings.json` (user-level for all projects, or `.vscode/settings.json` per workspace):

```json
{
  "codeReview.reviewsFolder": "~/reviews"
}
```

The file *names* come from the review name you enter in **Start New Review** (prefilled with `branch-date`). Changing the folder takes effect immediately — move existing files there if you want to keep them, then switch to the review again.

Tip: add `.code-review/` to the reviewed repo's global gitignore (`~/.config/git/ignore`) so review files never show up as untracked changes — or point `codeReview.reviewsFolder` somewhere outside the repo entirely (e.g. `~/reviews`).

## Draft file workflow

1. Select code → `Cmd+Alt+D`. A block like this is appended to the draft, which opens beside your code:

   ```markdown
   ## src/pricing.ts:14-16 <!-- review:9f6c1a2b-… -->

   ```ts
   for (const i of items) {
     total += i.price;
   }
   ```

   ```

2. Type your comment under the block (Markdown, multi-line — anything until the next `##` block). Optionally add a priority on the `##` line: `## src/pricing.ts:14-16 [P1] <!-- review:… -->`.
3. Save the draft. Blocks with text become review comments (you'll see them appear as inline threads too); editing a block's text or priority later and saving again updates the comment.

Notes: blocks with no text under them are simply ignored until you write something, so you can queue up several selections first and write all the comments after. Deleting a block from the draft does **not** delete the comment — delete via the thread UI or the JSON file. Don't edit the `<!-- review:… -->` markers.

## GitHub setup (for PR submission)

1. Create a token:
   - **Fine-grained token** (recommended): repository access to the repos you review, with **Pull requests: Read and write** (and Contents: Read).
   - Or a **classic PAT** with the `repo` scope.
2. Run **Code Review: Set GitHub Token** and paste it. It's stored in VS Code's encrypted secret storage, not in settings.
3. Submitting uses the `origin` remote to find `owner/repo`, auto-detects the open PR for your current branch, and asks for a PR number if it can't.

**Limitation (GitHub's, not ours):** GitHub only accepts line comments on lines that are part of the PR diff. Comments on untouched lines are posted individually where possible, and any that GitHub rejects are listed in the *Code Review* output channel so you can paste them into the PR conversation manually.

## Data format

`<name>.json` is the source of truth — one entry per comment:

```json
{
  "version": 1,
  "updatedAt": "2026-07-14T10:12:00.000Z",
  "comments": [
    {
      "id": "9f6c…",
      "threadId": "1b2a…",
      "file": "src/pricing.ts",
      "startLine": 14,
      "endLine": 16,
      "selectedCode": "for (const i of items) {\n  total += i.price;\n}",
      "language": "typescript",
      "body": "This misses tax calculation — see `applyTax` in pricing.ts",
      "priority": "P1",
      "author": "Aryan",
      "branch": "feature/pricing",
      "commit": "abc1234",
      "createdAt": "2026-07-14T10:11:58.000Z",
      "resolved": false
    }
  ]
}
```

## Using it after cloning

The extension isn't on the marketplace — you build and install it from source. One-time setup:

**Prerequisites:** [Node.js](https://nodejs.org) 18+ (20+ recommended), VS Code 1.85+, and the `code` CLI on your PATH (in VS Code: `Cmd+Shift+P` → *Shell Command: Install 'code' command in PATH*).

```sh
git clone https://github.com/sriaryan18/code-review-vs-code-plugin.git
cd code-review-vs-code-plugin
npm install                                    # install dev dependencies
npm run package                                # compile + build the .vsix
code --install-extension local-code-review-*.vsix
```

Then reload any open VS Code windows (`Cmd+Shift+P` → *Developer: Reload Window*). You're ready: open a repo, select some code, hit `Cmd+Alt+R` — you'll be prompted for a review name and your first comment is in. See [Quick start](#quick-start) above for the full flow.

**Updating later:** `git pull`, then re-run `npm run package` and the `code --install-extension` line — the new version replaces the old one in place (your review files and GitHub token are untouched).

**Hacking on it instead:** open the folder in VS Code and press `F5` — it launches an Extension Development Host with the extension loaded from source, no install needed. `npm run watch` keeps the build current while you edit, and `npm test` runs the integration suite (downloads a private copy of VS Code into `.vscode-test/` on first run).

## Known limitations

- Single-root workspaces only (the first workspace folder is used).
- Comments are keyed to line numbers at the time you wrote them; if the file changes underneath, threads keep their original lines (like a PR review does, by design — the snippet in the JSON preserves what you commented on).
- GitHub submission needs the workspace to be a git repo with a GitHub `origin` remote.

## Roadmap ideas

- GitLab / Bitbucket submission
- Import existing PR comments into local threads
- Multi-root workspace support
# code-review-vs-code-plugin
