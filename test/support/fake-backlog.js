#!/usr/bin/env node
// A stand-in for the `backlog` CLI in the server tests: only the two writes the monitor server makes by itself.
//   backlog decision edit <id> -s <status>          rewrites the status line of backlog/decisions/<id> - *.md
//   backlog task edit <id> --add-label <label>      adds the label to backlog/tasks/<id> - *.md, whatever labels are there
//   backlog draft edit <id> --add-label <label>     adds it to backlog/drafts/<id> - *.md, whatever labels are there
//   backlog draft edit <id> --remove-label <label>  takes it away
// While $FAKE_BACKLOG_DIR/idle exists, a call ends well and writes nothing (a Backlog.md that does not know the command).
// With $FAKE_BACKLOG_MAJOR=2 it takes a decision status as Backlog.md 2 does: one of four words, the option in --decision=<text>.
// Every call is appended to $FAKE_BACKLOG_DIR/calls.jsonl. While $FAKE_BACKLOG_DIR/fail exists, every call fails.
const fs = require('fs');
const path = require('path');

const home = process.env.FAKE_BACKLOG_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(home, 'calls.jsonl'), `${JSON.stringify(args)}\n`);
if (fs.existsSync(path.join(home, 'fail'))) { console.error('fake backlog: told to fail'); process.exit(1); }

if (fs.existsSync(path.join(home, 'idle'))) process.exit(0);

const fileOf = (folder, id) => {
  const dir = path.join(process.cwd(), 'backlog', folder);
  const wanted = `id: ${id}`.toLowerCase();
  // Lines end where ^ and $ with the m flag see them, so a CR of a CRLF file is not part of the line.
  const name = fs.readdirSync(dir).find((n) => fs.readFileSync(path.join(dir, n), 'utf8').split(/[\r\n\u2028\u2029]/).some((line) => line.toLowerCase() === wanted));
  if (!name) { console.error(`fake backlog: no ${id}`); process.exit(1); }
  return path.join(dir, name);
};
const rewrite = (file, from, to) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));

// The labels are a block list, a flow list ("labels: [a, b]", "labels: []") or not there at all, in the head of the file.
const relabel = (file, on, label) => {
  const text = fs.readFileSync(file, 'utf8');
  const [, head, rest] = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?\n)---\n([\s\S]*)$/);
  const block = /^labels:(?: \[(.*)\])?\n((?:  - .*\n)*)/m;
  const [, flow = '', lines = ''] = head.match(block) || [];
  const had = [...flow.split(','), ...lines.split('\n').map((line) => line.slice(4))].map((name) => name.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);
  const labels = had.filter((name) => name !== label);
  if (on) labels.push(label);
  const written = labels.length ? `labels:\n${labels.map((name) => `  - ${name}\n`).join('')}` : 'labels: []\n';
  const all = `---\n${block.test(head) ? head.replace(block, written) : head + written}---\n${rest}`;
  fs.writeFileSync(file, text.includes('\r\n') ? all.replace(/\n/g, '\r\n') : all);
};

const [kind, verb, id, flag, value, section = ''] = args;
if (kind === 'decision' && process.env.FAKE_BACKLOG_MAJOR === '2') {
  if (!['proposed', 'accepted', 'rejected', 'superseded'].includes(value)) { console.error(`Upgraded Backlog 1.x data in here: config.\nInvalid status: ${value}. Valid statuses are: proposed, accepted, rejected, superseded`); process.exit(1); }
  if (section) rewrite(fileOf('decisions', id), /^(<!-- SECTION:DECISION:BEGIN -->)$[\s\S]*?^(<!-- SECTION:DECISION:END -->)$/m, (_all, begin, end) => `${begin}\n${section.slice('--decision='.length)}\n${end}`);
}
if (kind === 'decision' && verb === 'edit' && flag === '-s') rewrite(fileOf('decisions', id), /^status:.*$/m, `status: ${value}`);
else if (kind === 'task' && verb === 'edit' && flag === '--add-label') relabel(fileOf('tasks', id), true, value);
else if (kind === 'draft' && verb === 'edit' && ['--add-label', '--remove-label'].includes(flag)) relabel(fileOf('drafts', id), flag === '--add-label', value);
else { console.error(`fake backlog: unsupported ${args.join(' ')}`); process.exit(1); }
console.log(`Updated ${id}`);
