#!/usr/bin/env node
// Token usage per model for this project, counted from what Claude Code reports for each answer since the monitor was activated.
//   node monitor/usage.js            print the table
//   node monitor/usage.js --json     the same numbers as JSON
//   node monitor/usage.js --reset    forget the counts; the counting starts again now
//   node monitor/usage.js --no-scan  as without it: nothing is read but the counts
//   node monitor/usage.js --scan     says what replaced it
const config = require('./lib/config').loadConfigOrExit('usage');
const { resetUsage, readIndex, summarizeUsage, formatUsage, lostNote, readPriceFile, COST_NOTE } = require('./lib/usage');
const { tooOldForTokens } = require('./lib/claude-code');
const { resolvePrices } = require('./lib/prices');
const { isRefused } = require('./lib/state-file');
const { inQuotes } = require('./lib/plain-name');
const { envName, envValue } = require('./lib/env-names');

const FLAGS = ['--json', '--scan', '--no-scan', '--reset'];
const args = process.argv.slice(2);
const fail = (message, code = 1) => { console.error(`usage: ${message}`); process.exit(code); };
const unknown = args.find((arg) => !FLAGS.includes(arg));
if (unknown) fail(`unknown argument ${unknown}; the flags are ${FLAGS.join(' ')}`, 2);
if (!config.usage.enabled) fail('token usage counting is turned off for this project ("usage": { "enabled": false } in .claude/monitor.json)');
const has = (flag) => args.includes(flag);
if (envValue('AGENTDESK_TRANSCRIPTS_DIR')) console.error(`usage: ${envName('AGENTDESK_TRANSCRIPTS_DIR')} has no effect any more: no session transcript is read`);

try {
  if (has('--reset')) resetUsage(config);
  const index = readIndex(config.stateDir);
  const old = tooOldForTokens(config.stateDir, index.countedBy);
  const tooOld = old ? `Claude Code ${old.have} does not report its token counts: version ${old.need} or later is needed. The totals so far stay` : '';
  if (has('--scan')) console.log('--scan has nothing to do any more: Claude Code reports the tokens of each answer as it works, and no session transcript is read. Without it, this command prints the counts');
  else {
    const priceFile = readPriceFile(config.pricing === false ? '' : config.usage.pricesFile);
    const note = [lostNote(index), tooOld, priceFile.problem].filter(Boolean).join('. ');
    const summary = summarizeUsage(index, { prices: resolvePrices({ pricing: config.pricing, filePrices: priceFile.prices }) });
    console.log(has('--json') ? JSON.stringify({ project: config.name, ...summary, ...(summary.hasCost ? { costNote: COST_NOTE(summary.pricesCheckedOn, summary.priceSources) } : {}), ...(note ? { note } : {}) }, null, 2) : [formatUsage(summary, config.name), ...(note ? ['', note] : [])].join('\n'));
  }
}
catch (e) { fail(isRefused(e) ? e.message : inQuotes(e.message, 500)); }
