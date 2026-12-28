// Loaded by helpers.js into the test file and into every node program it starts: no test writes into ~/.agentdesk of the account that
// runs it. lib/session-binding.js takes the account's own folder whenever AGENTDESK_HOME is missing, relative, or inside the project,
// and code that saves there may swallow an error: so the write is refused and also noted in AGENTDESK_GUARD_LOG, which helpers.js
// turns into a failure of the test file. A program in another language is not watched.
const fs = require('fs');
const os = require('os');
const path = require('path');

const accountHome = () => { try { return os.userInfo().homedir; } catch { return os.homedir(); } };
const spellings = (dir) => { try { return [dir, fs.realpathSync.native(dir)]; } catch { return [dir]; } };
// AGENTDESK_GUARDED_FOLDER: the guard's own test names a folder of its own, so that a broken guard writes nothing real
const guarded = [...new Set(spellings(process.env.AGENTDESK_GUARDED_FOLDER || path.join(accountHome(), '.agentdesk')))];
const isGuarded = (target) => {
  if (typeof target !== 'string' && !Buffer.isBuffer(target) && !(target instanceof URL)) return false; // a descriptor: opened before
  const full = path.resolve(target instanceof URL ? target.pathname : String(target));
  return guarded.some((folder) => full === folder || full.startsWith(`${folder}${path.sep}`));
};

const append = fs.appendFileSync.bind(fs);
const refuse = (name, target) => {
  const what = `a test without a home of its own: ${name} on ${target} (give it AGENTDESK_HOME in a temp folder outside its project)`;
  try { if (process.env.AGENTDESK_GUARD_LOG) append(process.env.AGENTDESK_GUARD_LOG, `${what}\n`); } catch { /* the error below still says it */ }
  return Object.assign(new Error(what), { code: 'ERR_TEST_REAL_HOME' });
};
const opensToWrite = (flags = 'r') => (typeof flags === 'number' ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0 : /[wa+]/.test(flags));

// name -> which of the arguments are written to
const WRITES = { writeFile: [0], appendFile: [0], mkdir: [0], rm: [0], rmdir: [0], unlink: [0], chmod: [0], truncate: [0], rename: [0, 1], copyFile: [1], cp: [1], symlink: [1], link: [1] };
const watch = (holder, name, targets, isAsync) => {
  const real = holder[name];
  if (typeof real !== 'function') return;
  holder[name] = function guardedWrite(...args) {
    const target = name.startsWith('open') && !opensToWrite(args[1]) ? undefined : targets.map((i) => args[i]).find(isGuarded);
    if (target === undefined) return real.apply(this, args);
    const error = refuse(name, target);
    if (!isAsync) throw error;
    if (holder === fs.promises) return Promise.reject(error);
    return process.nextTick(args[args.length - 1], error);
  };
};
for (const [name, targets] of Object.entries({ ...WRITES, open: [0] })) {
  watch(fs, `${name}Sync`, targets, false);
  watch(fs, name, targets, true);
  watch(fs.promises, name, targets, true);
}
