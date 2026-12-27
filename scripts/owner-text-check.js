// Fails when something the owner typed on the monitor (the note or comment of a request) is word for word in a tracked file.
//   node scripts/owner-text-check.js [tree] [--all] [--project <folder>]
//   tree       the git checkout to search (default: this repository)
//   --all      every line of every tracked file. Without it, only the lines added since the merge base with main: a note that quotes
//              text the project already had must not fail every gate. export-clean.sh uses --all.
//   --project  the folder whose monitor state holds the requests (default: the main checkout of this repository)
// Before comparing, on both sides: comment markers at the start of a line (//, #, *) and Arabic vowel marks and tatweel are dropped,
// an escaped line break or tab inside a string (a literal \n, \r or \t) counts as a space, and whitespace is collapsed, so a text
// wrapped over several lines, or over a string's escaped line breaks, is found too. Texts under 20 characters are not searched, nor a
// single word (an address, a link, a path): that is a value the owner handed over, not their words; export-clean.sh looks for
// addresses itself.
// Allow list: .owner-text-allow in the root of the tree, one `<request id> <file>` per line (# starts a comment), for a note that
// quotes text a file must hold (the wording of a button, say). That request's texts are not reported in that file, in either mode;
// anywhere else they still are. It names ids and paths only, never the text. A line without both is an error (exit 2).
// It prints file:line and the request id, never the text. It says so and passes where it has nothing to compare: the tree is not a git
// checkout (a source zip), there is no monitor state (CI, another computer), or, without --all, there is no merge base with main.
// Exit: 0 clean or skipped, 1 found, 2 could not look (an unreadable state file is this, never "no requests").
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MIN_LENGTH = 20;
const ARCHIVE_NAME = /^requests-\d{4}-\d{2}\.jsonl$/;
const ALLOW_FILE = '.owner-text-allow';
const REPO = path.join(__dirname, '..');

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
// a worktree has no .monitor of its own
const mainCheckout = () => path.dirname(git(REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());

const ifThere = (read, otherwise) => { try { return read(); } catch (e) { if (e.code === 'ENOENT') return otherwise; throw e; } };
const isCheckout = (dir) => fs.existsSync(path.join(dir, '.git'));

const requestFiles = (project) => {
  const settings = JSON.parse(ifThere(() => fs.readFileSync(path.join(project, '.claude', 'monitor.json'), 'utf8'), '{}'));
  const state = path.resolve(project, settings.stateDir || '.monitor/state');
  const archive = path.resolve(project, settings.archiveDir || path.join(path.dirname(state), 'archive'));
  const archived = ifThere(() => fs.readdirSync(archive), []).filter((name) => ARCHIVE_NAME.test(name)).map((name) => path.join(archive, name));
  // not existsSync: it says "no" for a file that may not be looked at
  return [path.join(state, 'requests.jsonl'), ...archived].filter((file) => ifThere(() => fs.statSync(file), null));
};

const safeId = (id) => String(id).replace(/[^\w.-]/g, '?');

// The allowed pairs as "id file" keys. A malformed line throws: a typo must not pass for an empty list.
const readAllowList = (tree) => {
  const allowed = new Set();
  ifThere(() => fs.readFileSync(path.join(tree, ALLOW_FILE), 'utf8'), '').split('\n').forEach((raw, at) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const match = /^(\S+)\s+(.+)$/.exec(line);
    if (!match) throw Object.assign(new Error('malformed allow list'), { code: 'BADALLOW', path: `${ALLOW_FILE}:${at + 1}` });
    allowed.add(`${safeId(match[1])} ${match[2]}`);
  });
  return allowed;
};

const collapse = (text) => text.replace(/\s+/g, ' ').trim();
const normaliseLine = (line) => collapse(line.replace(/^\s*(?:\/\/+|#+|\*+)/, '').replace(/\\[nrt]/g, ' ').replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, ''));
const normalise = (text) => text.split('\n').map(normaliseLine).filter(Boolean).join(' ');

// The texts by their first MIN_LENGTH characters, so one pass over a file looks for all of them at once.
const indexNotes = (files) => {
  const index = new Map();
  const seen = new Set();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let row;
      try { row = JSON.parse(line); } catch { continue; } // an empty or half-written line
      for (const value of [row?.note, row?.comment]) {
        const text = typeof value === 'string' ? normalise(value) : '';
        if (text.length < MIN_LENGTH || !text.includes(' ') || seen.has(text)) continue;
        seen.add(text);
        const start = text.slice(0, MIN_LENGTH);
        if (!index.has(start)) index.set(start, []);
        index.get(start).push({ text, id: safeId(row.id) });
      }
    }
  }
  return { index, count: seen.size };
};

// The file normalised into one string, and where each of its lines starts in that string.
const flatten = (content) => {
  const starts = [];
  let flat = '';
  content.split('\n').forEach((line, at) => {
    const text = normaliseLine(line);
    if (!text) return;
    if (flat) flat += ' ';
    starts.push({ offset: flat.length, line: at + 1 });
    flat += text;
  });
  return { flat, starts };
};

const findIn = (content, index) => {
  const { flat, starts } = flatten(content);
  const hits = [];
  // the line that holds the character at `offset`
  const lineAt = (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (starts[middle].offset <= offset) low = middle; else high = middle - 1;
    }
    return starts[low].line;
  };
  for (let at = 0; at + MIN_LENGTH <= flat.length; at += 1) {
    const candidates = index.get(flat.slice(at, at + MIN_LENGTH));
    if (!candidates) continue;
    for (const { text, id } of candidates) {
      if (flat.startsWith(text, at)) hits.push({ line: lineAt(at), lastLine: lineAt(at + text.length - 1), id });
    }
  }
  return hits;
};

const trackedText = (tree, file) => {
  const full = path.join(tree, file);
  // a tracked file can be deleted here, and a submodule or a link has no text of its own
  if (!ifThere(() => fs.lstatSync(full), null)?.isFile()) return '';
  const bytes = fs.readFileSync(full);
  return bytes.includes(0) ? '' : bytes.toString('utf8');
};

const mergeBase = (tree) => { try { return git(tree, 'merge-base', 'HEAD', 'main').trim(); } catch (e) { if (typeof e.status === 'number') return ''; throw e; } };

// The files changed since `base`, each with the ranges of its added lines. Uncommitted changes of tracked files count.
const addedLines = (tree, base) => {
  const diff = git(tree, '-c', 'core.quotePath=false', 'diff', '--unified=0', '--find-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', base, '--');
  const added = new Map();
  for (const chunk of diff.split(/^diff --git /m).slice(1)) {
    const name = /^\+\+\+ b\/([^\t\n]*)/m.exec(chunk.split(/^@@ /m)[0]); // none for a deleted or binary file
    if (!name) continue;
    const ranges = [...chunk.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].map(([, first, count = '1']) => [Number(first), Number(first) + Number(count) - 1]);
    added.set(name[1], ranges.filter(([first, last]) => last >= first));
  }
  return added;
};

const check = (tree, project, { all = false } = {}) => {
  const files = requestFiles(project);
  if (!files.length) return { skipped: 'no monitor requests on this computer', hits: [] };
  const base = all ? '' : mergeBase(tree);
  if (!all && !base) return { skipped: 'no merge base with main', hits: [] };
  const { index, count } = indexNotes(files);
  const allowList = readAllowList(tree);
  const hits = [];
  let allowed = 0;
  if (count) {
    const added = all ? null : addedLines(tree, base);
    for (const file of all ? git(tree, 'ls-files', '-z').split('\0').filter(Boolean) : added.keys()) {
      for (const { line, lastLine, id } of findIn(trackedText(tree, file), index)) {
        if (!all && !added.get(file).some(([first, last]) => line <= last && lastLine >= first)) continue;
        if (allowList.has(`${id} ${file}`)) allowed += 1; else hits.push({ file, line, id });
      }
    }
  }
  return { count, hits, allowed };
};

const main = (argv) => {
  const args = [...argv];
  const flag = args.indexOf('--project');
  const project = flag >= 0 ? args.splice(flag, 2)[1] : null;
  const all = args.includes('--all');
  const tree = path.resolve(args.find((arg) => arg !== '--all') || REPO);
  const skip = (why) => { console.log(`owner-text-check: skipped, ${why}`); return 0; };
  try {
    if (!isCheckout(tree) || (!project && !isCheckout(REPO))) return skip('not a git checkout');
    const { skipped, count, hits, allowed } = check(tree, project || mainCheckout(), { all });
    if (skipped) return skip(skipped);
    const where = all ? 'all tracked files' : 'the lines added since main';
    const allowedNote = allowed ? `, ${allowed} allowed by ${ALLOW_FILE}` : '';
    if (!hits.length) { console.log(`owner-text-check: clean (${count} owner texts, ${where}${allowedNote})`); return 0; }
    console.error(`owner-text-check: ${hits.length} place(s) in ${where} hold the owner's words. Replace them with invented text:`);
    for (const { file, line, id } of hits) console.error(`  ${file}:${line}  request ${id}`);
    return 1;
  } catch (e) {
    // a message of JSON.parse quotes what it read, which may be the owner's words
    console.error(`owner-text-check: could not look (${e.code || e.name}${e.path ? ` ${e.path}` : ''})`);
    return 2;
  }
};

module.exports = { check, main };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
