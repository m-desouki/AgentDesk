// The error lines of the server's own log (<state>/logs/server.log), for the diagnostics of a problem report and, the labelled ones,
// for the page's report alert (lib/problem-report.js readOwnProblems, TASK-692).
//   stampErrors   puts the time in front of every line the server process writes with console.error, warn or log, also the ones its
//                 libraries write; a later line of the same text (a stack) also gets "| ", which marks it as no error of its own;
//   parseLine     reads one such line back as { at, source, event, message }: source is a label from the fixed list below, never
//                 words from the line. null for a line that is not an error, and for the lines of a stack under one.
// A new console.error line needs its label here (or in NOT_ERRORS); test/diagnostics.test.js looks for lines without one.
const { format } = require('util');
const { escapeRegExp } = require('./plain-name');

const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/;

// [how the line starts, the label]. What follows the match is the message.
const LABELS = [
  ...['could not write the action token file', 'could not read the gate locks', 'worktree sweep failed', 'could not create deploy.json',
    'agent activity sweep failed', 'coordinator line failed', 'ended-agents sweep failed', 'background jobs sweep failed', 'stall notice failed', 'plan limit check failed', 'agents archive failed', 'gate counter start failed', 'usage scan failed', 'usage start failed',
    'usage summary failed', 'net probe failed', 'worktree copies failed', 'state build failed', 'could not create details.json', 'could not close handed-over steps', 'could not close a finished click', 'could not read the running test files',
    'action failed', 'action check failed', 'could not record request', 'could not write the click on the idea', 'could not record the end of the write', 'could not mark the answer as read', 'could not save the setting', 'could not put the setting back',
    'the request is recorded, but applying it here failed', 'safety rebuild failed',
    'credit: the runs of an earlier server could not be settled', 'credit: the update could not be posted', 'credit: the cost of a run could not be recorded', 'credit: a run could not start', 'credit: a task was not finished', 'credit: the work of a run could not be committed', 'credit: what a run ended with could not be noted', 'credit: a change could not be told to the session', 'credit: the row of a run could not be removed', 'credit: a task could not be marked as tried', 'credit: a task was not started', 'credit: the ready tasks could not be read', 'credit: the typed key could not be used', 'credit: the key could not be looked at', 'credit: the limit could not be put back', 'credit: the end of the yes could not be noted', 'credit: the state could not be read', 'credit: the row of a run could not be closed', 'credit: a request failed', 'credit: the number of tasks at once cannot be used', 'credit: the credit host did not start', 'credit: the host of an earlier monitor could not be ended', 'credit host: its file could not be written', 'credit host: the work was not closed', 'credit: what became of the results could not be read', 'credit: where a run began could not be noted', 'credit: why a run was stopped could not be noted',
    "the page's settings cannot be used",
    'could not save the issued-requests ledger', 'page guard: could not save the last good page', 'page unavailable', 'gates failed',
    'schedule failed', 'schedule for the coordinator failed', 'schedule for the Stop hook failed', 'backlog freshness check failed', 'diagnostics failed',
    'request failed', 'unhandled', 'monitor server stopped by an uncaught error', 'state file', 'feed: archive skipped',
    'could not remove the ended waits',
    'scheduler: git read failed', 'scheduler: the list was not logged', 'scheduler: the read was not logged', 'scheduler refresh failed', 'ready tasks were not recorded',
    'janitor run failed', 'janitor card failed', 'report send failed',
    'load guard: feed line not written', 'load guard failed', 'load cards: sweep failed',
    'auto gate failed',
    'work watch: the facts could not be read', 'work watch: the open clicks could not be read', 'work events failed', 'work holds failed', 'work events not written', 'work pass failed',
  ].map((label) => [new RegExp(`^${escapeRegExp(label)}(?![\\w-])`), label]),
  [/^page guard: index\.html or i18n\.js does not compile/, 'page does not compile'],
  [/^could not close the user-action card(?: \S+)?/, 'could not close the user-action card'],
  [/^could not note the applied decision(?: \S+)?/, 'could not note the applied decision'],
  [/^could not note the reopened decision(?: \S+)?/, 'could not note the reopened decision'],
  [/^backlog .*? failed(?=:)/, 'backlog command failed'],
  [/^backlog draft (?:edit|archive) \S+ ended without an error(?=,)/, 'backlog command without effect'],
  [/^archive .*? failed(?=\s|$)/, 'archive failed'],
  [/^agent activity: cannot read/, 'agent activity: cannot read'],
  [/^stall notice for .*? not posted/, 'stall notice not posted'],
  [/^test-names: could not read/, 'test names: could not read'],
  [/^health(?=:| failed)/, 'health failed'],
];
// "merge: ", "usage: " and "agentdesk guard: " are what the commands in lib/merge-guarded.js and lib/guard-install.js print in a
// terminal; the server never runs them.
const NOT_ERRORS = [/^\| /, /^merge: /, /^remote[- ]gate(?: check)?: /, /^usage: /, /^agentdesk guard: /, /^credit host: ended \(/, /^monitor for .* on http:/, /^monitor server stopped by \S+ \(pid /, /^archive: /, /^closed agent rows (?:that ended without a word|whose transcripts ended)/, /^closed background job rows whose shell has ended/, /^\d+ request line\(s\) in requests\.jsonl were not written by this server/,
  // (TASK-692) what the server did, not what failed: these raised the report alert as unknown errors
  /^load guard: (?:started \S+ again\b|\S+ not started again: its folder )/, /^credit host: a restart of the monitor was announced/, /^removed \d+ old folders of credit runs/, /^asked to stop, with this project's token$/];

const labelOf = (text) => {
  for (const [start, label] of LABELS) {
    const found = start.exec(text);
    if (found) return { label, message: text.slice(found[0].length).replace(/^[\s:]+/, '') };
  }
  return null;
};
const isError = (text) => !NOT_ERRORS.some((pattern) => pattern.test(text));

const parseLine = (line) => {
  const found = STAMP.exec(line);
  if (!found || !isError(found[2])) return null;
  const known = labelOf(found[2]);
  // a line nobody listed is counted, without its words
  return { at: found[1], source: known ? known.label : 'other', event: '', message: known ? known.message : '' };
};

const stampErrors = (target = console, now = () => new Date().toISOString()) => {
  for (const method of ['error', 'warn', 'log'].filter((name) => target[name])) {
    const write = target[method].bind(target);
    target[method] = (...args) => {
      const [first, ...rest] = format(...args).split('\n');
      const found = STAMP.exec(first);
      const at = found ? found[1] : now();
      write([found ? first : `${at} ${first}`, ...rest.map((line) => `${at} | ${line}`)].join('\n'));
    };
  }
};

const SERVER_LOG = { file: 'server.log', parse: parseLine };

module.exports = { stampErrors, parseLine, labelOf, isError, SERVER_LOG };
