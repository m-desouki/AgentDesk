// Counts tokens. Claude Code loads this module inside itself (a "mod", named under "modules" in hooks.json; from Claude Code 2.1.287, in the
// desktop app 2.1.286, by its documentation; tried in the terminal and with -p) and calls it around each request to the model. Of an answer it takes the four token counts and the model's name,
// adds the time and an id, and hands them to record-tokens.js, which adds them to the project's totals. It never looks at the text of a
// prompt or an answer, and changes nothing about a request.
//
// A fault in here must cost a count, never an answer: everything around next() is caught, and nothing waits for the writer.
//
// Seen with Claude Code 2.1.355 and a scripted model:
//   turn.step      once per answer, also for an agent's, a retried or a resumed one; no usage when the request failed. `index` goes on
//                  when a fallback model takes over, so turn and index name one answer. Not called for the summary /compact asks for
//   turn.complete  once per turn, with the sum of its answers. After an interruption it is the only one that has the counts of the answer
//                  that was cut: turn.step ends without a result
//   session.end    once, also in print mode, with 1.5 seconds for all plugins together
const FLUSH_EVERY_MS = 15000; // within a turn: a process for each answer of ten agents at once would be felt
const WRITE_TIMEOUT_MS = 20000;
const END_WAIT_MS = 1000;
const MAX_WAITING = 1000; // RECENT_IDS in lib/usage.js is more than twice this: a batch sent again is still known there
const MAX_TURNS = 500;
const MAX_WRITERS = 3;
const COUNTS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

let waiting = [];
let writtenAt = 0;
const writing = new Set();
let isHeld = false; // a write was asked for while MAX_WRITERS ran: the first of them that ends starts it
const turns = new Map(); // turn id -> what turn.step already counted of it, for a turn heard from its first request on

const countsOf = (usage) => COUNTS.map((name) => (Number.isFinite(usage[name]) && usage[name] > 0 ? usage[name] : 0));
const keep = (id, model, counts) => {
  if (!counts.some((count) => count > 0)) return;
  waiting.push({ id, at: Date.now(), model, counts });
  if (waiting.length > MAX_WAITING) waiting = waiting.slice(-MAX_WAITING);
};

// Two at once are fine: the writer takes a lock. Holding one back would lose the last counts of a run that ends now.
const writeBatch = async ($) => {
  const batch = waiting;
  waiting = [];
  writtenAt = Date.now();
  try {
    // not $.process.hookEnv(): it makes a data folder for the plugin, and nothing here needs one
    const env = { CLAUDE_PROJECT_DIR: await $.session.root(), CLAUDE_PLUGIN_ROOT: $.plugin.root };
    // Windows: no `sh` on the PATH there, and starting node costs what the shell in front of it would
    const hooks = `${$.plugin.root}/hooks`;
    const writer = /^(?:[A-Za-z]:|\\\\)/.test(hooks) ? ['node', `${hooks}/record-tokens.js`] : ['sh', `${hooks}/on-tokens.sh`];
    const { exitCode } = await $.process.run(writer, { env, stdin: JSON.stringify(batch), timeoutMs: WRITE_TIMEOUT_MS });
    if (exitCode !== 0) throw new Error('not written');
  } catch { waiting = [...batch, ...waiting].slice(-MAX_WAITING); } // tried again with the next ones; the writer knows an id it has counted
};
const write = ($) => {
  if (!waiting.length) return;
  isHeld = writing.size >= MAX_WRITERS;
  if (isHeld) return;
  const run = writeBatch($).finally(() => {
    writing.delete(run);
    if (isHeld) write($);
  });
  writing.add(run);
};
// What is on its way, then what is left, a failed batch included.
const writeRest = async ($) => {
  await Promise.all(writing);
  write($);
  await Promise.all(writing);
};

export function register(on) {
  on('turn.step', async function* ($, e, next) {
    if (e.index === 0) {
      turns.set(e.turnId, COUNTS.map(() => 0));
      if (turns.size > MAX_TURNS) turns.delete(turns.keys().next().value);
    }
    const result = yield* next(e);
    try {
      if (result.usage) {
        const counts = countsOf(result.usage);
        const counted = turns.get(e.turnId);
        if (counted) turns.set(e.turnId, counted.map((count, i) => count + counts[i]));
        keep(`${e.turnId}:${e.index}`, result.usage.model, counts);
        if (Date.now() - writtenAt > FLUSH_EVERY_MS) write($);
      }
    } catch { /* one answer is not counted */ }
    return result;
  });

  on('turn.complete', async ($, e, next) => {
    const result = await next(e);
    try {
      const counted = turns.get(e.turnId);
      turns.delete(e.turnId);
      if (e.isAborted && counted && e.usage) keep(`${e.turnId}:cut`, e.usage.model, countsOf(e.usage).map((count, i) => Math.max(0, count - counted[i])));
      write($);
    } catch { /* they go with the next turn */ }
    return result;
  });

  on('session.end', async ($, e, next) => {
    if (waiting.length || writing.size) {
      const bound = new AbortController();
      try { await Promise.race([writeRest($), $.clock.sleep(END_WAIT_MS, { signal: bound.signal }).catch(() => {})]); } catch { /* the session ends without them */ }
      bound.abort();
    }
    return next(e);
  });
}
