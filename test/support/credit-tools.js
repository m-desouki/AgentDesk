// Stand-ins for the programs that work on Console credit starts: the system's key store and windows, and claude. No test touches the
// real ones. Each call is written to calls.jsonl beside them.
const fs = require('fs');
const path = require('path');

const program = (body) => `#!${process.execPath}
const fs = require('fs'); const path = require('path'); const dir = __dirname; const args = process.argv.slice(2); const me = path.basename(__filename);
const read = (name, or = '') => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return or; } };
const plan = JSON.parse(read('plan.json', '{}'));
const finish = (code, out = '') => { if (out) process.stdout.write(out + '\\n'); process.exitCode = code; };
const after = (ms, work) => setTimeout(work, ms || 0);
let input = ''; process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ me, args, input, env: process.env, pid: process.pid }) + '\\n');
  ${body}
});
`;
// Each account has an item of its own, as in the real stores.
const SECURITY = `const itemOf = (account) => path.join(dir, 'item-' + account);
  if (args[0] === '-i') { const m = /^add-generic-password -a (\\S+) -s "AgentDesk Console key" -T "" -w (\\S+)/.exec(input); after(plan.storeMs, () => { if (m && !plan.storeFails) fs.writeFileSync(itemOf(m[1]), m[2]); finish(0); }); return; }
  const file = itemOf(args[args.indexOf('-a') + 1]);
  if (!fs.existsSync(file)) return finish(44);
  if (args[0] === 'delete-generic-password') { fs.rmSync(file); return finish(0); }
  if (!args.includes('-w')) return finish(0, 'attributes');
  if (plan.deny) return finish(128);
  after(plan.readMs, () => finish(0, fs.readFileSync(file, 'utf8')));`;
// the hidden question is answered with the planned key, the other ones with yes / cancel / nothing
const OSASCRIPT = `const hidden = input.includes('with hidden answer');
  if (input.includes('buttons {"OK"}')) return finish(0);
  if (hidden) return plan.typed === undefined ? finish(1) : finish(0, plan.typed);
  if (plan.confirm === 'gone') return finish(0, '');
  after(plan.confirmMs, () => plan.confirm === 'no' ? finish(1) : finish(0, 'yes'));`;
const SECRET_TOOL = `const file = path.join(dir, 'item-' + args[args.indexOf('account') + 1]);
  if (plan.noService) { process.stderr.write('no such interface'); return finish(1); }
  if (args[0] === 'store' && plan.storeFails) return finish(1);
  if (args[0] === 'store') { fs.writeFileSync(file, input); return finish(0); }
  if (args[0] === 'clear' && plan.clearFails) { process.stderr.write('the collection is locked'); return finish(1); }
  if (args[0] === 'clear' && plan.clearFindsNothing && !fs.existsSync(file)) return finish(1);
  if (args[0] === 'clear') { fs.rmSync(file, { force: true }); return finish(0); }
  return args.includes('account') && fs.existsSync(file) ? finish(0, fs.readFileSync(file, 'utf8')) : finish(1);`;
const ZENITY = `if (args[0] === '--password') return plan.typed === undefined ? finish(1) : finish(0, plan.typed);
  finish(plan.confirm === 'no' ? 1 : 0);`;
// A claude that does what FAKE_PLAN says and reports it as the real one does. Like that one it gets the key from its apiKeyHelper, and
// with none it says so in an answer of its own. A run with a schema is a review: it answers with the next of plan.reviews ('good' where there
// is none; an object is the whole structured answer, null is none, 'cut' ends at its cap). plan.reviewWrites: a file it writes all the same. plan.answers: the model
// that answers instead of the one that was asked, all runs or { review, fix, build }. plan.fix 'nothing': a fix that changes nothing.
// plan.service: how the service fails, for every run or only for the kind plan.serviceFor; the fields are those of the real claude 2.1.355. plan.partial: a
// file that a build or a fix wrote before that. plan.serviceTimes: only so many runs end so, the later ones work. plan.leak: the error quotes the key.
// plan.capRuns { build, fix, review }: the first so many runs of the kind use up their slice (total_cost_usd plan.capUsd, 0.5 when not given). What each of
// them writes before: plan.capWrites, one word or a list by the run of the kind: 'new' (a file of its own: something new), 'same' (new file.txt again),
// 'none', 'add:<file>' or 'drop:<file>'.
// plan.cutCalls { total, outputTokens, isNextAsked, toldBytes (what the tools gave back within the last answer), isRetried }: the first build answers with tool calls that are cut off, as 2.1.358 prints them, and waits for our stop; then it
// says `total` as what it all cost. isNextAsked false: it had not announced a next request.
const BEGUN = { input_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
const FAILURES = {
  offline: { api_error_status: null, api_error: 'connection_failed', result: 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)' },
  // the same in one try, without a retry inside claude; and with the names that its event does not give yet
  offlineOnce: { api_error_status: null, api_error: 'connection_failed', retries: [], result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" },
  offlineNamed: { api_error_status: null, api_error: 'connection_failed', retries: [[null, 'ECONNREFUSED'], [null, 'ENOTFOUND']], result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" },
  // cut off in the middle of an answer, and then the service could not be reached; its events name every other kind
  cutThenOffline: { api_error_status: null, api_error: 'connection_failed', retries: [[null, 'ENOTFOUND']], aborted: true, usage: BEGUN, total_cost_usd: 0.00061, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" },
  resetThenOffline: { api_error_status: null, api_error: 'connection_failed', retries: [[null, 'ECONNRESET'], [null, 'ENOTFOUND']], result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" },
  begunThenOverloaded: { api_error_status: 529, api_error_type: 'overloaded_error', usage: BEGUN, result: 'API Error: 529 Overloaded.' },
  cutThenOverloaded: { api_error_status: 529, api_error_type: 'overloaded_error', retries: [[null, 'unknown'], [529, 'overloaded']], result: 'API Error: 529 Overloaded.' },
  cut: { api_error_status: null, api_error: 'connection_failed', result: 'API Error: Connection to the API was lost (ECONNRESET). This is usually temporary — try again.' },
  silent: { api_error_status: null, api_error: 'request_timeout', result: 'Request timed out.' },
  overloaded: { api_error_status: 529, api_error_type: 'overloaded_error', result: 'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.' },
  proxyAuth: { api_error_status: 407, result: 'API Error: 407 Proxy Authentication Required' },
  declined: { api_error_status: null, stop_reason: 'refusal', result: "API Error: Sonnet 5.6's safeguards flagged this message" },
  odd: { api_error_status: 400, api_error_type: 'invalid_request_error', result: 'API Error: 400 something odd' },
  hanging: { api_error_status: null, hangs: true, result: '' },
  cutAtCap: { api_error_status: null, subtype: 'error_max_budget_usd', stop_reason: 'max_tokens', retries: [], total_cost_usd: 0.64, result: '' },
  // as the real claude 2.1.358 ends after its own tries to go on: it counts the cut answers in its sum
  tooLong: { api_error_status: null, api_error: 'max_output_tokens', stop_reason: 'stop_sequence', retries: [], total_cost_usd: 0.32, result: "API Error: Claude's response exceeded the 16000 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable." },
};
const CLAUDE = `const FAILURES = ${JSON.stringify(FAILURES)}; const send = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
  const isReview = args.includes('--json-schema'); const isFix = !isReview && input.startsWith('A review asked'); const kind = isReview ? 'review' : isFix ? 'fix' : 'build';
  const before = read('calls.jsonl').split('\\n').slice(0, -1).filter((line) => line.includes('"me":"claude"')).map((line) => JSON.parse(line));
  const at = before.filter((call) => call.args.includes('--json-schema') === isReview).length;
  const what = (plan.runs || {})[kind] || (kind === 'build' ? process.env.FAKE_PLAN || 'done' : 'done');
  const model = (typeof plan.answers === 'object' ? plan.answers[kind] : plan.answers) || args[args.indexOf('--model') + 1]; const { apiKeyHelper } = JSON.parse(args[args.indexOf('--settings') + 1]);
  // another payer, and the run ends only when the test makes the file FAKE_RELEASE: a process of its own holds the output open till then
  if (what === 'heldpayer') require('child_process').spawn(process.execPath, ['-e', "setInterval(() => { if (require('fs').existsSync(process.argv[1])) process.exit(); }, 50); setTimeout(() => process.exit(), 90000);", process.env.FAKE_RELEASE], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref();
  send({ type: 'system', subtype: 'init', apiKeySource: what === 'payer' || what === 'heldpayer' ? 'none' : 'apiKeyHelper' });
  const command = what === 'nochannel' ? apiKeyHelper.replace(/'\\d+'$/, "'1'") : apiKeyHelper;
  const asked = what === 'otherpayer' ? { status: 0, stdout: 'somebody else' } : require('child_process').spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
  const key = asked.stdout.trim();
  if (asked.status !== 0 || !key) { process.stderr.write('apiKeyHelper failed: ' + asked.stderr); send({ type: 'assistant', message: { id: 'e1', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }); send({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: 'Your apiKeyHelper script is failing', total_cost_usd: 0 }); return; }
  const usage = { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1000 };
  if (what === 'badkey') { send({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: 'invalid x-api-key: ' + key, total_cost_usd: 0 }); return; }
  // An end that comes only after a second run has its task: 'latekey' the refusal, 'latetamper' the same after it changed its git link,
  // 'latenet' and 'netfirst' a lost connection, late and at once. 'mute': this one never hears anything from the service
  const lost = { ...FAILURES.cut, usage: { input_tokens: 0, output_tokens: 0 } }; const refusal = { api_error_status: 401, result: 'invalid x-api-key' };
  const late = { latekey: [4000, refusal], latetamper: [4000, refusal], latenet: [4000, lost], netfirst: [0, lost] }[what];
  if (late) { const wait = setInterval(() => { if (read('calls.jsonl').split('"me":"claude"').length < 3) return; clearInterval(wait); setTimeout(() => { if (what === 'latetamper') fs.writeFileSync('.git', 'gitdir: /somewhere/else'); send({ type: 'result', subtype: 'success', is_error: true, total_cost_usd: 0, ...late[1] }); }, late[0]); }, 100); return; }
  if (what === 'mute') { process.on('SIGINT', () => process.exit(130)); setInterval(() => {}, 1000); return; }
  if (what === 'orgkey') { send({ type: 'result', subtype: 'success', is_error: true, api_error_status: 400, result: 'API Error: 400 This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.', total_cost_usd: 0 }); return; }
  if (what === 'nocredit') { send({ type: 'result', subtype: 'success', is_error: true, result: 'Your credit balance is too low', total_cost_usd: 0 }); return; }
  const isOver = plan.serviceTimes && before.filter((call) => call.args.includes('--json-schema') === isReview).length > plan.serviceTimes;
  const next = isOver && plan.then && before.filter((call) => call.args.includes('--json-schema') === isReview).length <= plan.then.serviceTimes ? FAILURES[plan.then.service] : null;
  const service = plan.service && !isOver && (!plan.serviceFor || plan.serviceFor === kind) ? FAILURES[plan.service] : next;
  if (service) {
    if (plan.partial && !isReview) { send({ type: 'assistant', message: { id: 'm1', model, usage } }); fs.writeFileSync(plan.partial, 'half'); }
    for (const [error_status, error] of service.retries || [[service.api_error_status, service.api_error_status ? 'overloaded' : 'unknown']]) send({ type: 'system', subtype: 'api_retry', attempt: 1, error_status, error });
    if (service.aborted) send({ type: 'assistant', message: { id: 'c1', model, usage: service.usage }, aborted: true });
    // an event of claude's own (no answer, no tokens): once the run has heard it, it has heard the retries before it
    if (service.hangs) { process.on('SIGINT', () => process.exit(130)); send({ type: 'assistant', message: { id: 'r1', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }); setInterval(() => {}, 1000); return; }
    send({ type: 'assistant', message: { id: 'e1', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } });
    send({ type: 'result', subtype: 'success', is_error: true, total_cost_usd: plan.partial ? 0.02 : 0, usage: plan.partial && !isReview ? usage : { ...usage, input_tokens: 0, output_tokens: 0 }, ...service, result: service.result + (plan.leak ? ' ' + key : '') }); return;
  }
  const kindOfCall = (call) => (call.args.includes('--json-schema') ? 'review' : call.input.startsWith('A review asked') ? 'fix' : 'build');
  const nth = before.filter((call) => kindOfCall(call) === kind).length - 1; // this call is the last of them
  if (plan.cutCalls && kind === 'build' && nth === 0) {
    const stream = (event) => send({ type: 'stream_event', event }); const ask = () => send({ type: 'system', subtype: 'status', status: 'requesting' });
    fs.writeFileSync('half.txt', 'half');
    const waiting = setInterval(() => {}, 1000);
    process.on('SIGINT', () => { clearInterval(waiting); send({ type: 'result', subtype: 'error_during_execution', is_error: true, stop_reason: 'max_tokens', errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=max_tokens'],
      usage: { ...usage, input_tokens: 2000, output_tokens: plan.cutCalls.outputTokens || 32000 }, total_cost_usd: plan.cutCalls.total }); });
    for (const id of ['c1', 'c2']) {
      ask();
      stream({ type: 'message_start', message: { id, model, usage: { ...usage, output_tokens: 1 } } });
      send({ type: 'assistant', message: { id, model, usage: { ...usage, output_tokens: 1 } } });
      stream({ type: 'content_block_start', content_block: { type: 'tool_use' } });
      if (id === 'c2' && plan.cutCalls.toldBytes) send({ type: 'user', message: { role: 'user', content: 'x'.repeat(plan.cutCalls.toldBytes) } });
      if (id === 'c2' && plan.cutCalls.isRetried) send({ type: 'system', subtype: 'api_retry', attempt: 1, error_status: 529, error: 'overloaded' });
      stream({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 16000 } });
    }
    if (plan.cutCalls.isNextAsked !== false) ask();
    return;
  }
  if (plan.capRuns && nth < (plan.capRuns[kind] || 0)) {
    send({ type: 'assistant', message: { id: 'm1', model, usage } });
    const writes = (Array.isArray(plan.capWrites) ? plan.capWrites[nth] : plan.capWrites) || 'new';
    if (!isReview && writes === 'new') fs.writeFileSync('part ' + kind + ' ' + nth + '.txt', 'part');
    if (!isReview && writes === 'same') fs.writeFileSync('new file.txt', 'work');
    if (!isReview && writes.startsWith('add:')) fs.writeFileSync(writes.slice(4), 'added');
    if (!isReview && writes.startsWith('drop:')) fs.rmSync(writes.slice(5), { force: true });
    send({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, result: '', total_cost_usd: 'capUsd' in plan ? plan.capUsd : 0.5 }); return;
  }
  // listening, or deaf, before the answer is out: a test stops the run as soon as the run has heard it
  if (what === 'hang') process.on('SIGINT', () => process.exit(130));
  if (what === 'deaf') process.on('SIGINT', () => {});
  send({ type: 'assistant', message: { id: 'm1', model, usage } });
  if (what === 'hang' || what === 'payer' || what === 'deaf') { setInterval(() => {}, 1000); return; }
  if (what === 'crash') { process.stderr.write('stack with ' + key); process.exitCode = 1; return; }
  if (isReview) {
    if (plan.reviewWrites) fs.writeFileSync(plan.reviewWrites, 'by the review');
    const planned = (plan.reviews || [])[at - 1]; const verdict = planned === undefined ? 'good' : planned;
    const isCut = what === 'cap' || verdict === 'cut'; const structured_output = isCut ? null : typeof verdict === 'string' ? { verdict, findings: verdict === 'changes' ? [{ file: 'new file.txt', line: 1, text: 'finding ' + at + ' about ' + key }] : [] } : verdict;
    send({ type: 'result', subtype: isCut ? 'error_max_budget_usd' : 'success', is_error: isCut, result: 'the verdict is good', ...(structured_output && { structured_output }), total_cost_usd: 0.03 }); return;
  }
  if (what === 'pointer') fs.writeFileSync('.git', 'gitdir: /somewhere/else');
  if (what.startsWith('file:')) { const file = what.slice(5); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'work'); }
  else if (isFix && plan.fix !== 'nothing') fs.writeFileSync('fix ' + at + '.txt', 'fixed');
  else if (!isFix && what !== 'nothing') fs.writeFileSync('new file.txt', plan.work || 'work');
  send({ type: 'result', subtype: what === 'cap' ? 'error_max_budget_usd' : 'success', is_error: what === 'cap', result: 'Done with ' + key + ' and sk-ant-other-0123456789', total_cost_usd: 0.03 });`;

// { dir, programs, claude, plan(changes), calls(name) }
// `asked()`: the text of each question of ours, without the one for the key.
const makeTools = (dir) => {
  const files = { security: SECURITY, osascript: OSASCRIPT, 'secret-tool': SECRET_TOOL, zenity: ZENITY, claude: CLAUDE };
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), program(body), { mode: 0o755 });
  const at = (name) => path.join(dir, name);
  const itemFiles = () => fs.readdirSync(dir).filter((name) => name.startsWith('item-')).map(at);
  const tools = {
    dir, claude: at('claude'),
    mac: { security: at('security'), osascript: at('osascript') },
    linux: { 'secret-tool': at('secret-tool'), zenity: at('zenity') },
    plan: (changes) => fs.writeFileSync(at('plan.json'), JSON.stringify(changes)),
    calls: (name) => { let text = ''; try { text = fs.readFileSync(at('calls.jsonl'), 'utf8'); } catch { /* none yet */ } return text.split('\n').slice(0, -1) // the last piece is empty, or a call that another stand-in is still writing
      .filter(Boolean).map((line) => JSON.parse(line)).filter((call) => !name || call.me === name); },
    items: () => itemFiles().map((file) => fs.readFileSync(file, 'utf8')),
    dropItems: () => { for (const file of itemFiles()) fs.rmSync(file); },
    asked: () => tools.calls().filter(({ me, input }) => me === 'osascript' && !input.includes('with hidden answer') && !input.includes('buttons {"OK"}')).map(({ input }) => /display dialog "((?:\\.|[^"\\])*)"/.exec(input)[1]),
  };
  return tools;
};

module.exports = { makeTools };

// Preloaded into a server or a command under test (NODE_OPTIONS=--require): it gets the stand-ins of $CREDIT_TOOLS instead of the system's.
if (process.env.CREDIT_TOOLS) {
  const tools = JSON.parse(process.env.CREDIT_TOOLS);
  // a test may run a copy of the plugin: then it is that copy's code that gets the stand-ins
  const beside = require('path').join(require('path').dirname(process.argv[1] || ''), 'lib');
  const lib = require('fs').existsSync(`${beside}/credit-client.js`) ? beside : require('path').join(__dirname, '../../plugin/monitor/lib');
  const keys = require(`${lib}/console-key`);
  const makeKey = keys.createConsoleKey;
  keys.createConsoleKey = (options) => makeKey({ ...options, platform: tools.platform, programs: tools.programs });
  // The credit host has an environment built from nothing, so what makes it one of a test is handed on here, by a server that is one already.
  const client = require(`${lib}/credit-client`);
  const commandOf = client.hostCommand;
  const TEST_NAMES = ['NODE_OPTIONS', 'CREDIT_TOOLS', 'TEST_OWNER_PID', 'TEST_CPU_FILE', 'AGENTDESK_GUARD_LOG', 'AGENTDESK_KEEP_TEMP', 'AGENTDESK_NO_SYSTEM_KEY', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'];
  client.hostCommand = (options, env) => { const { args, env: given } = commandOf(options, env); return { args, env: { ...given, ...Object.fromEntries(TEST_NAMES.filter((name) => process.env[name]).map((name) => [name, process.env[name]])) } }; };
  const service = require(`${lib}/credit-service`);
  const makeService = service.createCreditService;
  service.createCreditService = (options) => {
    const made = makeService({ ...options, consoleKey: keys.createConsoleKey(options), claude: tools.claude, extraEnv: { FAKE_PLAN: tools.fakePlan }, reach: async () => tools.reach || 'yes', ...(tools.isUnsupported ? { isUnsupported: true } : {}) }); // no test looks at the real service
    return tools.stateFails ? { ...made, state: async () => { throw new Error(tools.stateFails); } } : made;
  };
}
