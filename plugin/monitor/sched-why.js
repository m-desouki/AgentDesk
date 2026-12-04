// Tell the scheduler why a suggestion was not followed (feeds its learning data; nothing here changes any suggestion).
// Usage: node monitor/sched-why.js TASK-n <owner|rule|unseen|order|model> ["short note"]
//   owner  the owner asked for it       rule   a rule is missing       unseen  something the scheduler cannot see
//   order  the scheduler ranked wrongly model  the wrong model was suggested
//   node monitor/sched-why.js --list [days]   the recent reasons and their count per code
// Item: TASK-n, MAIN or DEPLOY. One line goes into sched-overrides.jsonl in the state folder.
const { loadConfigOrExit } = require('./lib/config');
const { recordOverride, readOverrides, tally, CODES } = require('./lib/scheduler/learn/overrides');

const stateDir = loadConfigOrExit('sched-why.js').stateDir;
const args = process.argv.slice(2);
const usage = (why) => { console.error(`sched-why.js: ${why}\nusage: sched-why.js <TASK-n|MAIN|DEPLOY> <${CODES.join('|')}> ["note"]\n   or: sched-why.js --list [days]`); process.exit(1); };

if (args[0] === '--list') {
  const days = Math.min(90, Math.max(1, Math.floor(Number(args[1]) || 7)));
  const rows = readOverrides(stateDir, Date.now() - days * 86400000);
  console.log(JSON.stringify({ days, total: rows.length, byCode: tally(rows), recent: rows.slice(-10) }, null, 2));
  process.exit(0);
}
if (args.length < 2 || args.length > 3) usage('give an item, a reason code and an optional note');
try {
  const row = recordOverride(stateDir, { item: args[0], code: args[1], note: args[2] || '' });
  console.log(`${row.item}: ${row.code}${row.suggested ? ` (suggested ${row.suggested.action}${row.suggested.model ? `@${row.suggested.model}` : ''})` : ''}`);
} catch (e) { usage(e.message); }
