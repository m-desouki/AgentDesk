#!/usr/bin/env node
// A stand-in for the `backlog` CLI in the server tests: only the two writes the monitor server makes by itself.
//   backlog decision edit <id> -s <status>          rewrites the status line of backlog/decisions/<id> - *.md
//   backlog task edit <id> --add-label <label>      adds the label to backlog/tasks/<id> - *.md
// Every call is appended to $FAKE_BACKLOG_DIR/calls.jsonl. While $FAKE_BACKLOG_DIR/fail exists, every call fails.
const fs = require('fs');
const path = require('path');

const home = process.env.FAKE_BACKLOG_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(home, 'calls.jsonl'), `${JSON.stringify(args)}\n`);
if (fs.existsSync(path.join(home, 'fail'))) { console.error('fake backlog: told to fail'); process.exit(1); }

const fileOf = (folder, id) => {
  const dir = path.join(process.cwd(), 'backlog', folder);
  const name = fs.readdirSync(dir).find((n) => new RegExp(`^${id}(?!\\d)`, 'i').test(n));
  if (!name) { console.error(`fake backlog: no ${id}`); process.exit(1); }
  return path.join(dir, name);
};
const rewrite = (file, from, to) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));

const [kind, verb, id, flag, value] = args;
if (kind === 'decision' && verb === 'edit' && flag === '-s') rewrite(fileOf('decisions', id), /^status:.*$/m, `status: ${value}`);
else if (kind === 'task' && verb === 'edit' && flag === '--add-label') rewrite(fileOf('tasks', id), /^labels: \[\]$/m, `labels:\n  - ${value}`);
else { console.error(`fake backlog: unsupported ${args.join(' ')}`); process.exit(1); }
console.log(`Updated ${id}`);
