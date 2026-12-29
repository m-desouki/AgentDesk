# Contributing to AgentDesk

Thanks for looking. AgentDesk is small on purpose: plain Node.js, no dependencies, no build step. Changes that keep it that way are the easiest to accept.

## Before you start

- For anything bigger than a small fix, open an issue first and say what you want to change and why.
- Security problems do not go in public issues: see [SECURITY.md](SECURITY.md).
- By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setting up

```
git clone https://github.com/m-desouki/AgentDesk.git
cd AgentDesk
npm test
claude plugin validate plugin
```

Needs Node.js 22 or later and git, and Claude Code for `claude plugin validate`. There is nothing to install. The tests start real servers on free ports and use `ps` and `git`. If you run them through Claude Code and its sandbox blocks that, run them outside it, for example in your own terminal (in `auto` mode a classifier, not you, may approve such a run for Claude). A few tests need the `backlog` command, a Chrome or, on macOS, the `claude` program, and are skipped, with the reason, without it. The one that runs `claude` uses a made-up key and a server of its own, behind a wall of the system (`sandbox-exec`) that leaves it no network and no way to your sign-in.

To look at the page while you work:

```
node scripts/make-demo.js /tmp/agentdesk-demo --language en
```

The folder must be new. Then run the command after `start it:` and open the address after `open:`. The page file and the dictionary are read on every request, so a reload shows your change. The server and its libraries are loaded once: restart it after changing them.

## Rules of the code

- **No dependencies.** Node.js built-ins only, in the plugin and in the tests. If a library would really help, open an issue first.
- **One project never touches another.** Every script finds its project from the working directory (hooks: from the session's project). Nothing is global, nothing is shared between projects.
- **Hooks must never break a session.** A hook that fails writes to `logs/hooks.log` and exits 0.
- **State writes go through `lib/safe-write.js`** (locked, atomic, with a previous copy).
- **Every word the owner reads lives in `plugin/monitor/i18n.js`**, in Arabic and in English. `test/i18n.test.js` fails on text written anywhere else, on a key that exists in one language only, and on diacritics or Arabic-Indic digits in the Arabic text. Arabic is semi-formal Modern Standard Arabic.
- **The page must work in both directions.** Use logical CSS properties (`margin-inline-start`, `inset-inline-end`), and check a layout change at 1440 and 390 px in both languages.
- **Never close what the project did not start.** Changes to the janitor need a test with a fake process list in `test/janitor*.test.js`.
- **No personal or project data** in examples, tests or docs. Use `my-app`, `TASK-12`, `/Users/dev/…`.
- Comments say why, not what. Names are full words.

## Tests

`npm test` runs everything in `test/` with Node's own test runner. To run some files only, name them: `node scripts/test.js test/cli.test.js test/config.test.js` (or `npm test -- test/cli.test.js`), with paths from the repository's root. It has the settings, the lock and the time limit of the whole run; `node --test <files>` has none of the three. Before a commit, `npm run guards` (under a minute, no lock) runs the tests that fail when a list was not kept up (credit host files, error labels, git call values, hooks) and says what to add where. Add a test with every behaviour change; a bug fix comes with a test that fails without it. Tests use throwaway projects in the temp folder (`test/helpers.js`) and never a real one. Make a temp folder with `tmpDir` from there: it is removed when the test process ends. `AGENTDESK_KEEP_TEST_FOLDERS=1 npm test` keeps them, to look into a failure. Only one `npm test` runs at a time on a computer: a second one says who holds the lock and waits; a run of named files (`node --test`) does not ([reference](docs/REFERENCE.md)). A time limit around the command (`timeout 600 npm test`) counts that wait, so leave room for another whole run, also in what you tell an agent to run. On Windows, which is not supported yet, the files in `test/windows-skips.json` are skipped by name; a new test file runs there unless you list it with a reason.

## Pull requests

Fork the repository and make a branch for your change. Open the pull request against `main`.

- One change per pull request, with a description of what the owner or the coordinator will see differently.
- `npm test` and `claude plugin validate plugin` pass (`npm test` with no file named runs the second too, where `claude` is on PATH). GitHub runs `npm test` on Linux and macOS (`.github/workflows/test.yml`), and on Windows in a job that may fail. A macOS job cancelled after 15 minutes with no steps got no machine; no test ran. It is rerun automatically when nothing else failed.
- A line in `CHANGELOG.md`, under "Unreleased", for what a user will notice. When behaviour, a config key, a command or a tool changes, end the line with a short `docs:` note saying what the user docs must say. The user docs (`README.md`, `docs/GUIDE.md`, `docs/REFERENCE.md`, `README.ar.md`, `docs/ar/`) are not edited with the change: they are updated once, at release, in both languages. The exception is what a test looks up there (a config key or command added, renamed or removed and a renamed variable, in both references; the allow rules `init` prints, in both READMEs and guides; the typed-words rule, in `docs/GUIDE.md`): change that with the change. What the plugin does on a user's machine (a hook, a file, a program, a network use) is listed in full in one place, `plugin/README.md`: change it there, with the change.
- Commit messages: a short subject that says what changed for the user, then why.

## Check by hand before a release

On a scratch project (a new folder, a free port, a Backlog.md backlog), with the page open. Never on a project somebody works on.

1. Two tasks, the second depends on the first: Remaining names the first as the reason, Ready now lists only the first.
2. The first `In Progress` with an agent: one row, step Build, counted in Agents. A second agent on it: each shows its own percentage.
3. In a worktree, tick a criterion with `backlog`: the status stays the main folder's. Archive a task the worktree also holds: it stays archived.
4. An agent that fails, on an `In Progress` and on a `To Do` task: both red, with an alert.
5. A review that asks for changes, a fix, a review that passes: back to Build, then Task gate.
6. A failing gate: red, with the test's name. Then a passing one: Merge.
7. Merge, MAIN gate, deploy, `Done`: Merge, Full gate, Deploy, live, 100%.
8. A decision, a question and a step on one task: the hand, the tab title and Remaining give the same number.
9. Answer one card in two tabs: the second is refused with a message, and the answered card keeps its title.
10. Stop the server for 70 seconds, end an agent meanwhile, start it: "connection lost", then the right state within 40 seconds.
11. Damage a task file: an alert names it.
12. Every open task is in Live operations or in Remaining, never in neither. Repeat 1 and 8 in Arabic at 570 px.

## Releasing (maintainers)

1. The checks by hand above.
   With the monitor of a real project running, run `node <AgentDesk folder>/scripts/page-truth.js` in that project's folder: it changes nothing and lists where the page contradicts git or the backlog (exit 1; 2 when it could not look).
   Then compare the page with the published one: `node scripts/compare-page.js` (needs Chrome and the release tags: `git fetch --tags`; a few minutes). It shows the newest tag and this checkout the same made-up project at 360, 570 and 1400 px, in Arabic and English, tabs and panels, and lists each part the published page had and this one lacks, with pictures side by side in the folder it names. Anything missing stops the release (exit 1; 2 when it could not look). A removal the owner accepted goes in `.page-removals` (beside this file, not in git), one a line: `part | places | the owner's answer (the card's id)`, the part as printed, the places `*` or `en 1400 finished` (language, width, view; `*` for any field, commas between). The accepted lines appear in `report.txt`: keep it with the release. Words that differ are listed there as warnings and stop nothing; looks, icons and order are not compared: look at the pictures too.

2. Update the version in `package.json`, `plugin/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` (the MCP server reads it from `plugin.json`), and add the section to `CHANGELOG.md`. Then update the user docs, in English and Arabic, from the `docs:` notes of that section, then remove those notes from the section: it is published as the release notes.
   Does the release mend a security fault in a file that `test/credit-host-files.json` lists? Then set `OLDEST_ACCEPTED` in `plugin/monitor/lib/credit-host-file.js` to its version. A credit host goes on with its old code after an update, and only this ends the older ones.
3. `npm test`, `claude plugin validate plugin --profile directory --strict`.
4. If the public repository is published from a clean copy, run `scripts/export-clean.sh` and check its output.
5. After the push to `main`, wait until the tests pass on GitHub for that commit. They run after the push, so a failure is fixed in a new version, and the failed one is not released. A macOS job that got no machine is not a failure: a local macOS `npm test` of the same commit counts. A red Linux job stops the release.
6. Make the release. Only a maintainer with write access to the repository does this, and it is public at once. The tag is the version with a `v` (`v1.0.0`), on the commit of `main` that brought that version in (the full 40-character hash). Run this in a checkout that has that version's `CHANGELOG.md`:

```
node scripts/release-notes.js 1.0.0 > release-notes.tmp && \
gh release create v1.0.0 --repo m-desouki/AgentDesk --target <full commit hash> --title "AgentDesk 1.0.0" --notes-file release-notes.tmp
rm release-notes.tmp
```

`gh` creates the tag with the release. Do not move or reuse a tag that is already public.
