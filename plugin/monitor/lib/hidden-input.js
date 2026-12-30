// Reads one secret line from the terminal without showing it, not even its length (credit-key.js).
//   askHidden({ question, problemOf, tries }) -> the text, null when it was cancelled, '' when no try gave a usable one
// From the start to the end the terminal is in raw mode and this is its only reader, so nothing is echoed by the terminal: not a
// second paste, and not one that comes late. What answers no question is dropped, and must not reach the shell afterwards.
const fs = require('fs');
const tty = require('tty');

const keyboard = { question: null, escape: '', lastInput: 0, isInterrupted: false };

const interrupt = () => { keyboard.isInterrupted = true; if (keyboard.question) answer(null); };
// Ctrl-C or a signal with no question open (the key is being saved): the caller has a moment to end by itself. A save that hangs is
// ended with it, and the handler of the exit puts the terminal back.
const STOP_WITHIN_MS = 3000;
const stop = () => {
  if (!keyboard.question) setTimeout(() => process.exit(130), STOP_WITHIN_MS).unref();
  interrupt();
};
const answer = (value) => { const { resolve } = keyboard.question; keyboard.question = null; process.stdout.write('\n'); resolve(value); };
const onKey = (ch) => {
  keyboard.lastInput = Date.now();
  if (ch === '\u0003') { stop(); return; }
  // what the terminal sends by itself (focus, paste marks, arrow keys) is not typing
  if (keyboard.escape) {
    keyboard.escape += ch;
    if (keyboard.escape.length === 2 ? !'[O'.includes(ch) : /[@-~]/.test(ch)) keyboard.escape = '';
    return;
  }
  if (ch === '\u001b') { keyboard.escape = ch; return; }
  const { question } = keyboard;
  if (!question) return;
  if (ch === '\r' || ch === '\n') answer(question.text.trim());
  else if (ch === '\u0004') answer(null);
  else if (ch === '\u007f' || ch === '\b') question.text = question.text.slice(0, -1);
  else if (ch >= ' ') question.text += ch;
};
// Drops input for `ms`, and then until nothing came for a moment.
const swallow = async (ms) => {
  const start = Date.now();
  do await new Promise((resolve) => { setTimeout(resolve, 50); });
  while (Date.now() - start < ms || (Date.now() - keyboard.lastInput < 300 && Date.now() - start < ms + 5000));
};
const ask = async (question) => {
  await swallow(150); // the rest of an earlier paste, or a second Enter, does not answer this
  if (keyboard.isInterrupted) return null;
  return new Promise((resolve) => { keyboard.escape = ''; keyboard.question = { text: '', resolve }; process.stdout.write(question); });
};

const open = () => {
  const { stdin, stdout } = process;
  stdout.on('error', () => {}); // a closed terminal
  // Made now, while the terminal is there: Node asks for it when it lets go of an input that ended, and on macOS opening it for a
  // terminal that is gone never returns, so no signal handler runs either.
  process.stderr.on('error', () => {});
  stdin.on('error', interrupt).on('end', interrupt);
  const terminals = [0, 1, 2].filter((fd) => tty.isatty(fd));
  process.on('exit', () => {
    try { stdin.setRawMode(false); } catch { /* the terminal is gone */ }
    // Node may abort (signal 6, seen on Node 20) when it cannot set back a terminal that is gone; it leaves a closed one alone.
    for (const fd of terminals.filter((each) => !tty.isatty(each))) try { fs.closeSync(fd); } catch { /* closed already */ }
  });
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) process.on(name, stop);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.on('data', (chunk) => { for (const ch of chunk) onKey(ch); });
};

const askHidden = async ({ question, problemOf, tries = 3 }) => {
  for (let i = 0; i < tries; i += 1) {
    const text = await ask(question);
    if (text === null) return null;
    const problem = problemOf(text);
    if (!problem) return text;
    process.stdout.write(`${problem}\n`);
  }
  return '';
};

module.exports = { open, askHidden, swallow };
