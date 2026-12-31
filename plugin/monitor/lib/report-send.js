// (TASK-692, decision-464) «Send now» in the report window: the owner reads the exact text first, then one click sends it as a GitHub
// issue with the owner's own `gh` (GitHub's command line tool), signed in on this machine. Nothing is ever sent without that click: the
// page posts here only from the button under the text it shows (POST /api/report/send, the same proofs as every page click).
//   sendReport   checks the title and body, finds gh on PATH, asks it whether it is signed in, then runs
//                `gh issue create --repo <REPORT_REPO> --title <title> --body-file -` with the body on stdin: no shell, no prompt.
//                -> { ok: true, url } | { ok: false, reason } with a reason from REASONS, which the page has words for.
// The repository is fixed here, the same one the page's GitHub button opens (index.html REPORT_NEW_ISSUE; test/report-send.test.js
// checks both): a request can set the text, never where it goes.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { redact } = require('./redact');

const REPORT_REPO = 'm-desouki/AgentDesk';
const ISSUE_URL = /^https:\/\/github\.com\/m-desouki\/AgentDesk\/issues\/\d+$/;
const MAX_TITLE = 256;
const MAX_BODY = 24000; // the page fits the body under this (its diagnostics lose lines), below the server's 32 KiB for a request
const CHECK_MS = 15000;
const CREATE_MS = 60000;
// no-gh: gh is not on PATH; signed-out: gh is there and not signed in to github.com; secret: the text holds what looks like a key
// (the page masks keys before it shows the text, so this is a last net); invalid: no title or body, or too long; busy: a send is
// running; failed: gh ran and did not give an issue's address; timeout: gh issue create did not end within CREATE_MS, so the issue may
// exist all the same (the owner checks GitHub before trying again).
const REASONS = ['no-gh', 'signed-out', 'secret', 'invalid', 'busy', 'failed', 'timeout'];

// gh as PATH finds it, an absolute path; '' when there is none. Only PATH: no guessed folder, so a test's PATH decides which gh runs.
const findGh = (env = process.env, platform = process.platform) => {
  const names = platform === 'win32' ? ['gh.exe', 'gh.cmd', 'gh.bat'] : ['gh'];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter((one) => path.isAbsolute(one))) {
    for (const name of names) {
      const file = path.join(dir, name);
      try { if (fs.statSync(file).isFile()) { if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK); return file; } } catch {}
    }
  }
  return '';
};

// gh never waits for a person: no prompt, no update notice, no pager, no colour.
// GH_HOST: github.com, whatever host the owner's gh points to by default; GH_REPO is dropped: the repository is only REPORT_REPO.
const ghEnv = (env) => ({ ...Object.fromEntries(Object.entries(env || {}).filter(([name]) => name !== 'GH_REPO')), GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', PAGER: 'cat', NO_COLOR: '1', GH_FORCE_TTY: '' });

const runGh = (gh, args, { env, input = null, timeout, run = execFile }) => new Promise((resolve) => {
  try {
    const child = run(gh, args, { env: ghEnv(env), timeout, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
    if (child && child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(input ?? ''); }
  } catch (error) { resolve({ error, stdout: '', stderr: '' }); }
});

const checkText = ({ title, body } = {}) => {
  if (typeof title !== 'string' || typeof body !== 'string') return 'invalid';
  if (!title.trim() || !body.trim() || [...title].length > MAX_TITLE || [...body].length > MAX_BODY || /[\r\n]/.test(title)) return 'invalid';
  if (redact(title, { prose: true }) !== title || redact(body, { prose: true }) !== body) return 'secret';
  return '';
};

// Why gh failed, for the server's log (the page gets the reason only): the first line it wrote on its error output, masked, else how it
// ended. Never the error's own message: Node puts the whole command there, the title the owner wrote with it.
const whyOf = ({ error, stderr }) => {
  const said = String(stderr || '').split('\n').map((line) => line.trim()).find(Boolean);
  if (said) return redact(said).slice(0, 200);
  if (!error) return 'no issue address in its answer';
  if (error.killed) return 'timed out';
  if (error.signal) return `ended by ${error.signal}`;
  if (Number.isInteger(error.code)) return `exit code ${error.code}, nothing on its error output`;
  return typeof error.code === 'string' && /^E[A-Z]+$/.test(error.code) ? error.code : 'it did not start';
};

let sending = false;
const sendReport = async (text, { env = process.env, platform = process.platform, run = execFile, log = console.error } = {}) => {
  const bad = checkText(text && typeof text === 'object' ? text : {});
  if (bad) return { ok: false, reason: bad };
  if (sending) return { ok: false, reason: 'busy' };
  sending = true;
  try {
    const gh = findGh(env, platform);
    if (!gh) return { ok: false, reason: 'no-gh' };
    const status = await runGh(gh, ['auth', 'status', '--hostname', 'github.com'], { env, timeout: CHECK_MS, run });
    if (status.error) return { ok: false, reason: status.error.code === 'ENOENT' ? 'no-gh' : 'signed-out' };
    const made = await runGh(gh, ['issue', 'create', '--repo', `github.com/${REPORT_REPO}`, '--title', text.title, '--body-file', '-'], { env, input: text.body, timeout: CREATE_MS, run });
    const url = made.stdout.split('\n').map((line) => line.trim()).filter(Boolean).pop() || '';
    if (made.error || !ISSUE_URL.test(url)) { log(`report send failed: ${whyOf(made)}`); return { ok: false, reason: made.error && made.error.killed ? 'timeout' : 'failed' }; }
    return { ok: true, url };
  } finally { sending = false; }
};

module.exports = { sendReport, findGh, checkText, REPORT_REPO, ISSUE_URL, REASONS, MAX_BODY, MAX_TITLE };
