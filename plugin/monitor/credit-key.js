#!/usr/bin/env node
// The Console key from the owner's own terminal, where the page's window cannot be opened: agentdesk credit-key add [id] | status | delete
//   add      reads the key hidden and saves it in the system's store. Where there is no such store, it says which project's
//            monitor waits for a key and up to what amount for that key, and hands it over (lib/key-hand-over.js); it is kept in no file.
//            Typing it is the yes to that amount. `id` is the one the page shows, needed when more than one waits
//   status   whether a key is saved for this project, and since when
//   delete   deletes this project's key, after a yes in a window of the system, frees it for another project, and turns the work on
//            Console credit off: also when no monitor runs that would do it (lib/credit-service.js)
// Every project has a key of its own (lib/key-owners.js): the project is the one that owns the working folder.
// The key is never an argument, and no input but a terminal's is read. What it lets the monitor do is in
// lib/credit-service.js. Everything it prints is plain ASCII: some terminals show no Arabic.
const { debuggerOpen } = require('./lib/no-debugger'); // first: this process holds the key for a moment
const { cliCommand } = require('./lib/cli-command');
const { loadConfig } = require('./lib/config');
const { createConsoleKey, keyProblem, KeyError } = require('./lib/console-key');
const spend = require('./lib/credit-spend');
const { waitingMonitors, giveKey, WAIT_ID } = require('./lib/key-hand-over');
const { stopRefusal } = require('./lib/platform');

const say = (text) => process.stdout.write(`${text}\n`);
const PROBLEMS = {
  empty: 'You pressed Enter but nothing was pasted.',
  subscription: 'That is a Claude sign-in token, not a Claude Console key.',
  admin: 'That is an admin key. Use a normal API key.',
  shape: 'That is not a full key. A Claude Console key begins with sk-ant-',
};
const FAILURES = {
  'no-store': 'The system store did not take the key. Nothing was saved.',
  'not-saved': 'The system store did not take the key. Nothing was saved.',
  'not-waiting': 'Nothing is waiting for a key.\nThis computer has no place to keep the key, so it is typed each time the monitor starts.\nTurn the work on, on the page, then type this command again.',
  gone: 'That project does not wait any more. The key was not used.',
  'no-project': 'No AgentDesk project can be read in this folder. Go to the folder of the project, then type this command again.',
  'key-record': 'The list of which project uses which key cannot be read. Nothing was changed.\nDelete ~/.agentdesk/credit/key-owners.json, then add the key of each project again.\nDeleting it makes a new random value: once a key is added again and you say yes, what was spent with it before no longer counts, in this project and in the others.\nThe keys of the other projects stay in the system store until each is saved again or deleted with credit-key delete.',
  busy: 'Another window or terminal is saving a key now. Nothing was changed. Try again in a moment.',
  debugger: 'A debugger is open on this command or on the monitor, and another program could read the key through it. Nothing was asked or changed.\nOpen another terminal, without NODE_OPTIONS, and type the command again. If it says so again, restart the monitor.',
  refused: 'Cancelled. Nothing was changed.',
  'no-answer': 'Nobody answered the question. Nothing was changed.',
};
// The other project's name, or its folder's, as far as this terminal can show it: letters of other scripts are left out.
const usedBy = ({ project, folder }) => `Another project uses this key: ${plain(project) || plain(folder) || '(its name cannot be shown here)'}. Nothing was changed.\nMake a new key for this project in Console, or first delete it in that project:\n  go to its folder and type ${cliCommand('credit-key delete')}`;
const failed = (e) => { if (e instanceof KeyError && e.code === 'key-used') { say(usedBy(e)); return 1; } return fail(e instanceof KeyError ? e.code : 'error'); };
const fail = (code, status = 1) => { say(Object.hasOwn(FAILURES, code) ? FAILURES[code] : 'It did not work.'); return status; };

// The argument itself is not repeated: it could be the key.
const usage = () => { say(`usage: ${cliCommand('credit-key add [id]|status|delete')}\nThe key is never written on the command line. If you did that, delete it in Console and make a new one.`); return 2; };

// What a typed key says yes to is shown before the key is asked for: a question the owner did not ask for could be waiting too.
const plain = (text) => String(text).replace(/[^\w.$-]/g, '').slice(0, 40);
const nameOf = ({ id, project, usd }) => `project ${plain(project) || plain(id)}, up to ${plain(usd)} with this key until you raise it`;
const chooseWaiting = (id) => {
  const chosen = waitingMonitors().filter((waiting) => !id || waiting.id === id);
  if (!chosen.length) { fail('not-waiting'); return null; }
  if (chosen.length > 1) {
    say(`More than one project waits for a key:\n${chosen.map((one) => `  ${plain(one.id)}  ${nameOf(one)}`).join('\n')}\nType the command again with the id that the page shows.`);
    return null;
  }
  say(`With this key, AgentDesk runs tasks by itself, with no question for each:\n  ${nameOf(chosen[0])}\nThe label of a task chooses its model: Haiku, Sonnet, Opus or Fable. If you did not turn that on, press Ctrl+C.`);
  return chosen[0];
};
const handOver = async (waiting, key) => {
  if (!await giveKey(waiting, key)) return fail('gone');
  say('The key was handed over. It is not saved: after a stop, a crash or a restart of the computer you type it again.');
  return 0;
};

const add = async (consoleKey, id) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) { say('Type this command in a terminal of your own. The key is not read from anywhere else.'); return 2; }
  if (debuggerOpen()) return fail('debugger');
  const isTyped = await consoleKey.mode() === 'typed';
  if (id && !isTyped) return usage();
  const waiting = isTyped ? chooseWaiting(id) : null;
  if (isTyped && !waiting) return 1;
  if (!isTyped) consoleKey.check(); // before the key is asked for
  const keyboard = require('./lib/hidden-input');
  keyboard.open();
  say('Paste your Claude Console key, then press Enter.\nNothing will show while you paste. That is normal.');
  const key = await keyboard.askHidden({ question: 'Key: ', problemOf: (text) => PROBLEMS[keyProblem(text)] || '' });
  let status = 1;
  if (key === null) say('Cancelled. Nothing was saved.');
  else if (!key) say('Nothing was saved.');
  else {
    // the reason is said here and not by main(): a late paste must be swallowed after a refusal too
    try {
      if (waiting) status = await handOver(waiting, key);
      else { await consoleKey.save(key); say('Saved in the store of this system, for this project alone.'); status = 0; }
    } catch (e) { status = failed(e); }
  }
  say('Do not paste the key again now.');
  await keyboard.swallow(1500); // a late paste must not reach the shell
  return status;
};

// A typed key goes to the monitor that waits for it, from any folder. The rest needs the project.
const projectHere = () => { try { const { root, name } = loadConfig(); return { root, name }; } catch { return {}; } };
// The key is gone by then: a record that cannot be changed now counts as off, or the monitor changes it.
const turnOff = () => {
  const { root } = projectHere();
  try { if (root && spend.readCredit(root).enabled) spend.changeCredit(root, { enabled: false, stopped: '' }); } catch { /* see above */ }
};
const main = async (args, consoleKey = createConsoleKey({ ...projectHere(), projects: [process.cwd(), process.env.CLAUDE_PROJECT_DIR] })) => {
  const [verb, ...rest] = args;
  const isNamed = verb === 'add' && rest.length === 1 && WAIT_ID.test(rest[0]);
  if ((rest.length && !isNamed) || !['add', 'status', 'delete'].includes(verb)) return usage();
  if (stopRefusal()) { say(`Work on Console credit is off: ${stopRefusal()}, and a run that spends must be one that can be stopped.`); return 1; }
  try {
    if (verb === 'add') return await add(consoleKey, rest[0]);
    consoleKey.check();
    const { saved, since, mode } = verb === 'delete' ? await consoleKey.remove() : await consoleKey.status();
    if (verb === 'delete') turnOff();
    if (verb === 'delete') say('This project uses no key now. The key it had can be used in another project.');
    else say(saved ? `A Console key for this project is saved on this computer since ${since.slice(0, 10)}.` : mode === 'typed' ? 'No key is saved. This computer has no place to keep one, so it is typed when the work on the credit is turned on.' : 'No Console key is saved for this project.');
    return 0;
  } catch (e) { return failed(e); }
};

module.exports = { main };
if (require.main === module) main(process.argv.slice(2)).then((status) => process.exit(status));
