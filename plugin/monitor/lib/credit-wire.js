// What the monitor's server and the credit host (credit-host.js) say to each other: one JSON object a line, over the pipe the host was started
// with, or over the socket the next server found it at. Every message is checked whole before anybody acts on it; one that is not exactly one of
// these, or a line that is too long, ends the connection, and with it the host.
//
// TO THE HOST
//   { id, call: 'state' | 'setting' | 'key' | 'stop', body }     as GET /api/credit and POST /api/credit/<call> (lib/credit-service.js), which checks the body
//   { id, call: 'restart', body: {} }                            the monitor restarts: wait for the next server
//   { look: true }                                               the tasks may have changed: look at them now
//   { end: true }                                                end the runs and yourself. In every format, for ever
// FROM THE HOST
//   { hello: { format, root, version, since, pid } }             first. Or { failed: code }, and it ends
//   { reply: id, status, value }                                 value: what the page gets
//   { view: { beside, parts } }                                  what the server's own pages and lists need between two questions (lib/credit-service.js)
//   { change: { type, target, choice, note } }                   for the coordinator's session (lib/credit-changes.js)
//
// WHAT THIS DOES NOT PROVE
//   Who is at the other end. A program of the same account can take the server's place at the socket. So nothing here gives it anything: no message holds
//   the key, a higher limit or a new yes opens a window of the system, and the tasks, the pause and the clicks the host reads itself, from the
//   project. The server has looked for the page's cookie before it hands a click on; the host cannot know that, and nothing may be built on it.
const { creditChangeText } = require('./credit-changes');
const { CREDIT_TASK } = require('./credit-folder');

const MAX_TO_HOST = 16 * 1024;
const MAX_FROM_HOST = 4 * 1024 * 1024;
const CALLS = ['state', 'setting', 'key', 'stop', 'restart'];

const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (value, names) => isPlain(value) && Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));
const isId = (value) => Number.isSafeInteger(value) && value > 0;
const isText = (value, max = 4096) => typeof value === 'string' && value.length <= max;
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isList = (value, isItem) => Array.isArray(value) && value.length <= 5000 && value.every(isItem);
const isTask = (value) => isText(value, 100) && CREDIT_TASK.test(value); // the one id a credit folder can have (lib/credit-folder.js)
const isTasks = (value) => isList(value, isTask);

const isForHost = (message) => (hasOnly(message, ['id', 'call', 'body']) ? isId(message.id) && CALLS.includes(message.call) && isPlain(message.body)
  : (hasOnly(message, ['look']) && message.look === true) || (hasOnly(message, ['end']) && message.end === true));

const isRunning = (run) => isPlain(run) && isTask(run.task);
const isLeft = (run) => isPlain(run) && isTask(run.task) && isText(run.id, 64) && isText(run.worktree) && isText(run.branch) && isText(run.outcome, 40) && isText(run.at, 40);
const isBeside = (value) => isPlain(value) && typeof value.isOn === 'boolean' && typeof value.isHeld === 'boolean' && isText(value.stop, 40) && isCount(value.atOnce) && isCount(value.unlabelled)
  && ['next', 'yours', 'tooDear', 'wrongLabel'].every((name) => isTasks(value[name])) && isList(value.running, isRunning) && isList(value.left, isLeft) && isText(value.reviewsFile)
  && (value.service === null || (isPlain(value.service) && isText(value.service.kind, 40) && isText(value.service.until, 40) && isTasks(value.service.waiting)))
  && (value.share === null || (isPlain(value.share) && ['ofTen', 'credit', 'started'].every((name) => isCount(value.share[name]))));
const isParts = (value) => hasOnly(value, ['folders', 'ended']) && isList(value.folders, isLeft) && isList(value.ended, (run) => isPlain(run) && isText(run.id, 64) && isTask(run.task) && isText(run.at, 40));
const isView = (value) => hasOnly(value, ['beside', 'parts']) && isBeside(value.beside) && isParts(value.parts);
const isHello = (value) => isPlain(value) && Number.isInteger(value.format) && isText(value.root) && isText(value.version, 40) && isText(value.since, 40) && isId(value.pid);
const isChange = (value) => hasOnly(value, ['type', 'target', 'choice', 'note']) && isText(value.type, 40) && isText(value.target, 40) && (value.choice === null || isText(value.choice, 40)) && isText(value.note, 40) && creditChangeText(value) !== '';
const isFromHost = (message) => (hasOnly(message, ['reply', 'status', 'value']) ? isId(message.reply) && Number.isInteger(message.status) && message.status >= 200 && message.status < 600 && isPlain(message.value)
  : hasOnly(message, ['hello']) ? isHello(message.hello)
    : hasOnly(message, ['failed']) ? isText(message.failed, 40)
      : hasOnly(message, ['view']) ? isView(message.view)
        : hasOnly(message, ['change']) && isChange(message.change));

// stream: a socket. onMessage(message): a checked one. onGone(why): once, 'closed' or 'bad message'. -> { say(message), close() }
const openWire = (stream, { isGood, maxLine, onMessage, onGone }) => {
  let rest = '';
  let isOver = false;
  const over = (why) => { if (isOver) return; isOver = true; stream.destroy(); onGone(why); };
  stream.setEncoding('utf8');
  stream.on('error', () => over('closed')).on('end', () => over('closed')).on('close', () => over('closed'));
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    if (rest.length > maxLine) { over('bad message'); return; }
    for (const line of lines) {
      if (isOver) return;
      let message = null;
      if (line.length <= maxLine) { try { message = JSON.parse(line); } catch { /* refused below */ } }
      if (!isGood(message)) { over('bad message'); return; }
      onMessage(message);
    }
  });
  return { say: (message) => { if (!isOver) stream.write(`${JSON.stringify(message)}\n`); }, close: () => { isOver = true; stream.destroy(); } };
};

module.exports = { openWire, isForHost, isFromHost, isPlain, CALLS, MAX_TO_HOST, MAX_FROM_HOST };
