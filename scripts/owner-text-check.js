// Fails when something the owner typed on the monitor (the note or comment of a request) is word for word in a tracked file.
//   node scripts/owner-text-check.js [tree] [--project <folder>]
//   tree       the git checkout whose tracked files are searched (default: this repository)
//   --project  the folder whose monitor state holds the requests (default: the main checkout of this repository)
// Whitespace is collapsed on both sides, so a text wrapped over several lines is found too. Texts under 20 characters are not searched, nor a single word
// (an address, a link, a path): that is a value the owner handed over, not their words; export-clean.sh looks for addresses itself.
// It prints file:line and the request id, never the text. With no state folder (CI, another computer) it says so and passes.
// Exit: 0 clean or skipped, 1 found, 2 could not look.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MIN_LENGTH = 20;
const ARCHIVE_NAME = /^requests-\d{4}-\d{2}\.jsonl$/;
const REPO = path.join(__dirname, '..');

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
// a worktree has no .monitor of its own
const mainCheckout = () => path.dirname(git(REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());

const ifThere = (read, otherwise) => { try { return read(); } catch (e) { if (e.code === 'ENOENT') return otherwise; throw e; } };

const requestFiles = (project) => {
  const settings = JSON.parse(ifThere(() => fs.readFileSync(path.join(project, '.claude', 'monitor.json'), 'utf8'), '{}'));
  const state = path.resolve(project, settings.stateDir || '.monitor/state');
  const archive = path.resolve(project, settings.archiveDir || path.join(path.dirname(state), 'archive'));
  const archived = ifThere(() => fs.readdirSync(archive), []).filter((name) => ARCHIVE_NAME.test(name)).map((name) => path.join(archive, name));
  return [path.join(state, 'requests.jsonl'), ...archived].filter((file) => fs.existsSync(file));
};

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

// The texts by their first MIN_LENGTH characters, so one pass over a file looks for all of them at once.
const indexNotes = (files) => {
  const index = new Map();
  const seen = new Set();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      let row;
      try { row = JSON.parse(line); } catch { continue; } // an empty or half-written line
      for (const value of [row?.note, row?.comment]) {
        const text = typeof value === 'string' ? collapse(value) : '';
        if (text.length < MIN_LENGTH || !text.includes(' ') || seen.has(text)) continue;
        seen.add(text);
        const start = text.slice(0, MIN_LENGTH);
        if (!index.has(start)) index.set(start, []);
        index.get(start).push({ text, id: String(row.id).replace(/[^\w.-]/g, '?') });
      }
    }
  }
  return { index, count: seen.size };
};

// The file with its whitespace collapsed, and where each of its lines starts in that string.
const flatten = (content) => {
  const starts = [];
  let flat = '';
  content.split('\n').forEach((line, at) => {
    const text = collapse(line);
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
  let next = 0;
  for (let at = 0; at + MIN_LENGTH <= flat.length; at += 1) {
    const candidates = index.get(flat.slice(at, at + MIN_LENGTH));
    if (!candidates) continue;
    for (const { text, id } of candidates) {
      if (!flat.startsWith(text, at)) continue;
      while (next + 1 < starts.length && starts[next + 1].offset <= at) next += 1;
      hits.push({ line: starts[next].line, id });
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

const check = (tree, project) => {
  const files = requestFiles(project);
  if (!files.length) return { skipped: true, hits: [] };
  const { index, count } = indexNotes(files);
  const hits = [];
  if (count) {
    for (const file of git(tree, 'ls-files', '-z').split('\0').filter(Boolean)) {
      for (const hit of findIn(trackedText(tree, file), index)) hits.push({ file, ...hit });
    }
  }
  return { skipped: false, count, hits };
};

const main = (argv) => {
  const args = [...argv];
  const flag = args.indexOf('--project');
  const project = flag >= 0 ? args.splice(flag, 2)[1] : null;
  try {
    const { skipped, count, hits } = check(path.resolve(args[0] || REPO), project || mainCheckout());
    if (skipped) { console.log('owner-text-check: skipped, no monitor requests on this computer'); return 0; }
    if (!hits.length) { console.log(`owner-text-check: clean (${count} owner texts)`); return 0; }
    console.error(`owner-text-check: ${hits.length} place(s) hold the owner's words. Replace them with invented text:`);
    for (const { file, line, id } of hits) console.error(`  ${file}:${line}  request ${id}`);
    return 1;
  } catch (e) {
    // a message of JSON.parse quotes what it read, which may be the owner's words
    console.error(`owner-text-check: could not look (${e.code || e.name})`);
    return 2;
  }
};

module.exports = { check, main };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
