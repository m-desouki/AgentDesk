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
if (!/^[\w-]+(\.json)?$/.test(name)) fail('bad file name');
const file = path.join(require('./lib/config').loadConfigOrExit('state-set').stateDir, name.endsWith('.json') ? name : `${name}.json`);
const parse = (s) => { try { return JSON.parse(s); } catch { return fail(`value is not valid JSON: ${s}`); } };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
if (a === '--delete') {
  if (!b) fail('--delete needs a key');
  updateJson(file, (d) => { delete d[b]; });
} else if (a === '--patch') {
  if (!b || c === undefined) fail('--patch needs <key.field> <json>');
  const [key, ...rest] = b.split('.');
  if (!rest.length) fail('--patch key must be key.field (use plain form to set a whole entry)');
  const val = parse(c);
  updateJson(file, (d) => {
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
