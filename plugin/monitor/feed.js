#!/usr/bin/env node
// Posts a short update to the monitor's news feed: node monitor/feed.js "<message>" [--kind info|done|warn|need] [--ref TASK-n|decision-n] [--truncate]
// A text over MAX_TEXT characters is refused with how much too long it is; --truncate cuts it instead, ending in "…".
// Everything after a lone `--` is message text, whatever it looks like: feed.js --kind warn -- "--kind is a flag"
// --auto marks a line a program writes by itself (the janitor): the page may fold it, and it tells the owner of no result.
// node monitor/feed.js --tail [N] prints the latest N entries (default 10) and posts nothing.
// Any other word starting with a dash and a letter is refused: `feed.js --tail 5` once posted "--tail 5" as news.
const crypto = require('crypto');
require('./lib/config').loadConfigOrExit('feed');
const { postFeedEntry } = require('./lib/archive-feed');
const { redact } = require('./lib/redact');
const { cliCommand } = require('./lib/cli-command');
const { inQuotes, named } = require('./lib/plain-name');
const { isRefused } = require('./lib/state-file');

const KINDS = ['info', 'done', 'warn', 'need'];
const MAX_TEXT = 300;

// 2: the arguments are wrong, nothing was tried
const fail = (msg, code = 2) => { console.error(`feed: ${msg}`); process.exit(code); };

const parseArgs = (argv) => {
  const out = { kind: 'info', ref: '', truncate: false, auto: false, tail: 0, words: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') { out.words.push(...argv.slice(i + 1)); break; }
    if (argv[i] === '--kind') out.kind = argv[++i] || '';
    else if (argv[i] === '--ref') out.ref = argv[++i] || '';
    else if (argv[i] === '--truncate') out.truncate = true;
    else if (argv[i] === '--auto') out.auto = true;
    else if (argv[i] === '--tail') out.tail = /^\d+$/.test(argv[i + 1] || '') ? Math.max(1, Number(argv[++i])) : 10;
    else if (/^--?[a-z]/i.test(argv[i])) fail(`unknown option ${argv[i]}: nothing was posted. Put the message after a lone -- if it really starts with a dash`);
    else out.words.push(argv[i]);
  }
  return out;
};

const { kind, ref, truncate, auto, tail, words } = parseArgs(process.argv.slice(2));
if (tail) {
  if (words.length) fail('--tail reads the feed; it takes no message');
  const path = require('path');
  let lines = [];
  try { lines = require('./lib/state-file').readStateTextOr(path.join(require('./lib/config').loadConfig().stateDir, 'feed.jsonl'), '').split('\n').filter(Boolean); } catch { /* no feed yet */ }
  for (const line of lines.slice(-tail)) {
    try { const e = JSON.parse(line); console.log(`${named(e.at)} ${named(e.kind)}${e.ref ? ` ${named(e.ref)}` : ''}: ${inQuotes(e.text, MAX_TEXT)}`); } catch { /* a torn line is skipped */ }
  }
  process.exit(0);
}
// (0.2.42) a feed line is shown on the page and kept for good: a token pasted into it is masked before it is posted
const given = redact(words.join(' ').trim(), { prose: true }).slice(0, 4000);
if (!given) fail(`usage: ${cliCommand('feed "<message>" [--kind info|done|warn|need] [--ref TASK-n|decision-n] [--truncate]')}`);
const chars = [...given];
if (chars.length > MAX_TEXT && !truncate) fail(`the text is ${chars.length} characters, ${chars.length - MAX_TEXT} over the feed's limit of ${MAX_TEXT}: nothing was posted. Shorten it, or pass --truncate to cut it to ${MAX_TEXT} characters ending in "…"`);
const text = chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT - 1).join('').trimEnd()}…` : given;
if (!KINDS.includes(kind)) fail(`kind must be one of ${KINDS.join('|')}`);
if (ref && !/^[\w.-]{1,64}$/.test(ref)) fail('invalid ref');

const entry = { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref, text, ...(auto ? { auto, ...(kind === 'info' ? { routine: true } : {}) } : {}) };
try { postFeedEntry(entry); } catch (e) { fail(`could not post (${isRefused(e) ? e.message : inQuotes(e.message, 500)})`, 1); }
console.log(`feed: posted ${entry.id}`);
