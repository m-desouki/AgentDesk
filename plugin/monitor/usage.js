#!/usr/bin/env node
// Token usage per model for this project, counted from Claude Code's session transcripts since the monitor was activated.
//   node monitor/usage.js            read what is new in the transcripts, then print the table
//   node monitor/usage.js --json     the same numbers as JSON
//   node monitor/usage.js --scan     only update the counts (the server runs this on a timer); prints nothing
//   node monitor/usage.js --no-scan  print what is already counted, without reading the transcripts
//   node monitor/usage.js --reset    forget the counts and count again from the transcripts that still exist
const config = require('./lib/config').loadConfigOrExit('usage');
const { scanUsage, resetUsage, readIndex, summarizeUsage, formatUsage, readPrices, COST_NOTE } = require('./lib/usage');
const { resolvePrices } = require('./lib/prices');

const FLAGS = ['--json', '--scan', '--no-scan', '--reset'];
const args = process.argv.slice(2);
const fail = (message, code = 1) => { console.error(`usage: ${message}`); process.exit(code); };
const unknown = args.find((arg) => !FLAGS.includes(arg));
if (unknown) fail(`unknown argument ${unknown}; the flags are ${FLAGS.join(' ')}`, 2);
if (!config.usage.enabled) fail('token usage counting is turned off for this project ("usage": { "enabled": false } in .claude/monitor.json)');
const has = (flag) => args.includes(flag);

try {
  if (has('--reset')) resetUsage(config);
  const index = has('--no-scan') ? readIndex(config.stateDir) : scanUsage(config);
  if (!has('--scan')) {
    const summary = summarizeUsage(index, { prices: resolvePrices({ pricing: config.pricing, filePrices: readPrices(config.usage.pricesFile) }) });
    console.log(has('--json') ? JSON.stringify({ project: config.name, ...summary, ...(summary.hasCost ? { costNote: COST_NOTE(summary.pricesCheckedOn) } : {}) }, null, 2) : formatUsage(summary, config.name));
  }
}
catch (e) { fail(e.message); }
