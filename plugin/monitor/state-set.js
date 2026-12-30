#!/usr/bin/env node
// Safe edit of a monitor state file (locked + atomic).
//   node monitor/state-set.js <file> <key> '<json value>'          set state/<file>.json[key] = value
//   node monitor/state-set.js <file> --patch <key.field> '<json>'  set one nested field of an existing entry (creates it if missing)
//   node monitor/state-set.js <file> --delete <key>                remove the key
// <file> = agents | details | user-actions | deploy | checks | gate-cache (or a name with .json). Value must be valid JSON (strings need quotes).
const path = require('path');
const { updateJson } = require('./lib/safe-write');
require('./lib/state-file').endOnRefusal('state-set');
const { cliCommand } = require('./lib/cli-command');
const fail = (m) => { console.error(`state-set: ${m}`); process.exit(2); };
const [name, a, b, c] = process.argv.slice(2);
if (!name || !a) fail(`usage: ${cliCommand("state-set <file> <key> '<json>' | <file> --patch <key.field> '<json>' | <file> --delete <key>")}`);
// only these: the other files of the state folder are written by the server or by their own commands
const FILES = ['agents', 'details', 'user-actions', 'deploy', 'checks', 'gate-cache'];
if (!FILES.includes(name.replace(/\.json$/, ''))) fail(`bad file name: state-set edits only ${FILES.join(', ')}`);
// names every object has already: a write to one is lost, or changes something else
const checkNames = (keys) => { if (keys.some((k) => ['__proto__', 'constructor', 'prototype'].includes(k))) fail('bad key'); };
checkNames(a === '--delete' ? [b] : a === '--patch' ? String(b).split('.') : [a]);
const file = path.join(require('./lib/config').loadConfigOrExit('state-set').stateDir, name.endsWith('.json') ? name : `${name}.json`);
const parse = (s) => { try { return JSON.parse(s); } catch { return fail(`value is not valid JSON: ${s}`); } };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
if (a === '--delete') {
  if (!b) fail('--delete needs a key');
  updateJson(file, (d) => { delete d[b]; });
} else if (a === '--patch') {
  if (!b || c === undefined) fail('--patch needs <key.field> <json>');
  const parts = b.split('.');
  // an id may hold dots (TASK-668.2, exec-task44.2): the numbers right after the first part belong to it, and so does the longest
  // start that is an entry already
  let shortest = 1;
  while (shortest < parts.length && /^\d+$/.test(parts[shortest])) shortest++;
  if (shortest >= parts.length) fail('--patch key must be key.field (use plain form to set a whole entry)');
  const val = parse(c);
  updateJson(file, (d) => {
    let length = parts.length - 1;
    while (length > shortest && !Object.hasOwn(d, parts.slice(0, length).join('.'))) length--;
    const key = parts.slice(0, length).join('.');
    const rest = parts.slice(length);
    let o = isObj(d[key]) ? d[key] : (d[key] = {});
    rest.slice(0, -1).forEach((k) => { o = isObj(o[k]) ? o[k] : (o[k] = {}); });
    o[rest[rest.length - 1]] = val;
  });
} else {
  if (b === undefined) fail('missing json value');
  const val = parse(b);
  updateJson(file, (d) => { d[a] = val; });
}
console.log(`state-set: ok ${path.basename(file)}`);
