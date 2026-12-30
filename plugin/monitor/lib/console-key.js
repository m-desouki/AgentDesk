// The owner's Console API key, for the tasks they run on their own Console credit (lib/credit-service.js). Off unless they turn it on.
//
// INTERFACE
//   createConsoleKey({ root, name, language, env, projects, platform, programs }) ->
//                             root, name: of the project whose key this is; everything below is about that one's key alone. '' where
//                             there is no project: then only mode() and the windows work. projects: its folders, for the switch below
//     mode()                  'keychain' (macOS) | 'secret-tool' (Linux with a secret service AND a program that can ask a question) |
//                             'typed' (anywhere else: the key is typed each time it is needed and kept nowhere)
//     status()                { saved, since, mode }. This is all that the page, a server answer or a command may ever say about the key
//     addFromDialog()         asks for the key in a system window that hides it, and saves it. Returns status()
//     save(key)               saves a key that was typed hidden in a terminal (credit-key.js). Returns status(). A save that fails
//                             leaves nothing, and the older key stays
//     takeTyped(key)          for 'typed': the key is this project's now, though no store keeps it. Returns since when
//     isCurrent(since)        does this project still use the key it had since then, saved or typed
//     countTag(key)           the tag the limit counts this key with (lib/key-owners.js countTag), or null where the note cannot be read
//     isGone()                this project has no key any more, for certain: it was deleted, or was not there when it was to be read.
//                             false where that cannot be told: a record that is broken, a store that is locked or does not answer
//     check()                 throws 'key-record' when nobody can tell which project uses which key
//     remove()                deletes it, after a yes in our window, and frees it for another project. Returns status()
//     hasWindow()             can this computer show a question of ours
//     confirm(question, yes)  asks it, with `yes` as the word on the button. Returns only after a yes, else throws KeyError
//     readAfterYes(question, yes)   the key, only after a yes to that question. The caller keeps it in memory at most, and hands it to
//                             the claude process of a run
//   keyProblem(text)          '' or why this is no usable key: 'empty' | 'subscription' | 'admin' | 'shape'
//   KeyError                  .code: 'no-key' | 'refused' | 'no-answer' | 'no-window' | 'no-store' | 'not-saved' | 'bad-key' | 'no-project' |
//                             'debugger' (this process can be read through one, lib/no-debugger.js: it takes no key) | 'busy' | 'key-record' | 'key-changed' (lib/credit-service.js) | 'key-used' (.project: the name of the one that uses it) and the codes of keyProblem
//                             behind 'key-'. Its text is made of the code alone, never of what a program printed
//
// WHERE THE KEY IS
//   In the system's own store, nowhere else, in an item of this project alone. <home>/credit/key-owners.json (lib/key-owners.js) says since
//   when, and holds no part of the key: only a fingerprint, so that one key is not saved in two projects. The key is
//   written to a program's stdin, never to a command line or a file. What a program prints is read and dropped, never logged.
//
// THE QUESTION BEFORE THE KEY IS READ
//   Our own window always comes first and names the amount and the project. On macOS the system may then ask a second
//   time, whether `security` may read the key: the item is saved with an empty list of trusted programs. That question names no amount, and
//   after "Always Allow" it no longer comes: then any program of this account can read the key. A Linux secret service never asks: there
//   every program of the account can read the key at any time.
//   An agent has no tool here that answers these windows. One that was given control of the screen could.
//
// The programs are looked for at fixed places, not on PATH: a project can change the PATH of the session that started the server.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const i18n = require('./i18n-safe');
const { isSystemOff } = require('./find-claude');
const { accountHome } = require('./session-binding');
const { debuggerOpen } = require('./no-debugger');
const { createKeyOwner, KeyError, SLOTS } = require('./key-owners');

const SERVICE = 'AgentDesk Console key';
const PLACES = {
  darwin: { security: ['/usr/bin/security'], osascript: ['/usr/bin/osascript'] },
  linux: { 'secret-tool': ['/usr/bin/secret-tool', '/usr/local/bin/secret-tool'], zenity: ['/usr/bin/zenity', '/usr/local/bin/zenity'], kdialog: ['/usr/bin/kdialog', '/usr/local/bin/kdialog'] },
};
const NOT_FOUND = 44; // security: the item is not there
const QUESTION_S = 120;
const QUICK_MS = 15 * 1000;
const ASK_AGAIN_MS = 60 * 1000; // for a secret service that did not answer yet
const MAX_OUTPUT = 64 * 1024;

const keyProblem = (text) => {
  if (typeof text !== 'string' || !text) return 'empty';
  if (/^sk-ant-(?:oat|ort)/.test(text)) return 'subscription'; // a Claude sign-in, not a key
  if (/^sk-ant-admin/.test(text)) return 'admin';
  return /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(text) ? '' : 'shape';
};

// AGENTDESK_NO_SYSTEM_KEY=1 (the tests set it): no store and no window of the system is used. It can only switch them off,
// and a project whose own Claude settings name it is not listened to (lib/find-claude.js isSystemOff).
const systemPrograms = (platform, env, projects) => {
  if (isSystemOff(env, projects)) return {};
  return Object.fromEntries(Object.entries(PLACES[platform] || {}).map(([name, places]) => [name, places.find((file) => fs.existsSync(file))]).filter(([, file]) => file));
};

const appleText = (text) => `"${String(text).replace(/[\\"]/g, '\\$&').replace(/\s+/g, ' ')}"`;

const createConsoleKey = ({ root = '', name = '', language = 'en', env = process.env, projects = [], platform = process.platform, programs = systemPrograms(platform, env, projects), clock = () => performance.now() } = {}) => {
  const project = root ? createKeyOwner({ root, name, env }) : null;
  const owner = () => { if (!project) throw new KeyError('no-project'); return project; };
  // HOME is the account's own: with another one macOS finds no keychain and offers to make one.
  const programEnv = () => {
    const kept = ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'];
    return { PATH: '/usr/bin:/bin', HOME: accountHome(), LANG: 'en_US.UTF-8', ...Object.fromEntries(kept.filter((name) => env[name]).map((name) => [name, env[name]])) };
  };
  // { code, out, quiet }. code: null when the program did not run or was ended. quiet: it printed no complaint.
  const run = (name, args, { input = '', timeoutMs = QUICK_MS } = {}) => new Promise((resolve) => {
    if (!programs[name]) { resolve({ code: null, out: '', quiet: false }); return; }
    let out = '';
    let quiet = true;
    const child = spawn(programs[name], args, { env: programEnv(), cwd: '/', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const end = (code) => { clearTimeout(timer); resolve({ code, out, quiet }); };
    child.on('error', () => end(null));
    child.on('close', (code) => end(code));
    child.stdout.setEncoding('utf8').on('data', (chunk) => { if (out.length < MAX_OUTPUT) out += chunk; });
    child.stderr.on('data', () => { quiet = false; });
    child.stdin.on('error', () => {}); // it ended before it read everything
    child.stdin.end(input);
  });

  const asker = () => ['zenity', 'kdialog'].find((name) => programs[name]);
  // secret-tool answers "no such item" with status 1 and no word; without a service it complains, or waits.
  const hasSecretService = async () => { const { code, quiet } = await run('secret-tool', ['lookup', 'service', `${SERVICE} probe`], { timeoutMs: 5000 }); return code !== null && quiet; };
  let knownMode = null;
  const findMode = async () => {
    if (platform === 'darwin') return programs.security && programs.osascript ? 'keychain' : 'typed';
    return programs['secret-tool'] && asker() && await hasSecretService() ? 'secret-tool' : 'typed';
  };
  // The answer is kept. 'typed' on a Linux that has the programs only for a while: the keyring may not have been up yet (the credit host
  // starts at login and lives for days). Not while a typed key is this project's: it would stop counting as there.
  let askAgainAt = Infinity;
  const mayChange = (found) => found === 'typed' && platform === 'linux' && Boolean(programs['secret-tool'] && asker());
  const mode = () => {
    if (knownMode && clock() >= askAgainAt && heldNow()?.mode !== 'typed') knownMode = null;
    if (knownMode) return knownMode;
    askAgainAt = Infinity;
    knownMode = findMode().then((found) => { if (mayChange(found)) askAgainAt = clock() + ASK_AGAIN_MS; return found; });
    return knownMode;
  };

  // With a record that cannot be read no key counts as there: what works with one ends. check() says why.
  const heldNow = () => { try { return project && project.held(); } catch { return null; } };
  const check = () => { owner().held(); };
  const isGone = () => { try { return Boolean(project) && project.held() === null; } catch { return false; } };
  const refuseDebugger = () => { if (debuggerOpen()) throw new KeyError('debugger'); };
  const status = async () => {
    const now = await mode();
    const held = heldNow();
    const isSaved = Boolean(held) && now !== 'typed' && held.mode === now;
    return { saved: isSaved, since: isSaved ? held.since : null, mode: now };
  };
  const isCurrent = async (since) => { const [now, held] = [await mode(), heldNow()]; return Boolean(held) && held.mode === now && held.since === since; };
  const takeTyped = async (key) => owner().takeTyped(key);
  const countTag = (key) => { try { return project ? project.countTag(key) : null; } catch { return null; } };

  const itemOf = (account) => ['-a', account, '-s', SERVICE];
  const secretOf = (account) => ['service', SERVICE, 'account', account];
  const removeStored = async (account) => {
    const now = await mode();
    if (now === 'secret-tool' && (await run('secret-tool', ['clear', ...secretOf(account)])).code !== 0) {
      // a clear that failed may leave the key there, and also ends so when there was nothing: only "no such item" (1, no word) says it is gone
      const { code, quiet } = await run('secret-tool', ['lookup', ...secretOf(account)]);
      if (code !== 1 || !quiet) throw new KeyError('no-store');
    }
    if (now !== 'keychain') return;
    // more than one can be there; the last call says that none is left
    for (let i = 0; i < 5; i += 1) {
      const { code } = await run('security', ['delete-generic-password', ...itemOf(account)]);
      if (code === NOT_FOUND) return;
      if (code !== 0) throw new KeyError('no-store');
    }
  };
  const remove = async () => {
    check();
    if ((await status()).saved) await confirm(i18n.translate(language, 'credit.window.delete'), i18n.translate(language, 'credit.window.deleteYes'));
    for (const slot of SLOTS) await removeStored(owner().account(slot));
    owner().free();
    return status();
  };

  const save = async (key) => {
    refuseDebugger();
    const problem = keyProblem(key);
    if (problem) throw new KeyError(`key-${problem}`);
    const now = await mode();
    if (now === 'typed') throw new KeyError('no-store');
    const { token, slot } = owner().take(key);
    const account = owner().account(slot);
    const older = SLOTS.filter((other) => other !== slot).map(owner().account);
    try {
      await removeStored(account); // what a save that was cut short left there
      await store(now, account, key);
      older.push(...owner().keep(token, now));
    } catch (e) {
      await removeStored(account).catch(() => {});
      try { owner().giveBack(token); } catch { /* it counts for two minutes at most, and not once this process is gone */ }
      throw e;
    }
    for (const other of older) await removeStored(other).catch(() => {}); // nobody reads these any more
    return status();
  };
  const store = async (now, account, key) => {
    if (now === 'keychain') {
      // the key has only letters, digits, - and _ (keyProblem), so it needs no quoting. -T "": no program is trusted
      await run('security', ['-i'], { input: `add-generic-password -a ${account} -s "${SERVICE}" -T "" -w ${key}\n` });
      // `security -i` does not say whether its command worked. This look at the item asks nothing: it does not read the key
      if ((await run('security', ['find-generic-password', ...itemOf(account)])).code !== 0) throw new KeyError('not-saved');
    } else if ((await run('secret-tool', ['store', `--label=${SERVICE}`, ...secretOf(account)], { input: key })).code !== 0) throw new KeyError('not-saved');
  };

  const windowOf = (lines) => run('osascript', ['-'], { input: `${lines.join('\n')}\n`, timeoutMs: (QUESTION_S + 10) * 1000 });
  const title = 'AgentDesk';
  const askForKey = async () => {
    const question = i18n.translate(language, 'credit.window.key');
    if (platform === 'darwin') {
      const [cancel, saveWord] = [i18n.translate(language, 'credit.window.cancel'), i18n.translate(language, 'credit.window.save')];
      return windowOf([
        `set answer to display dialog ${appleText(question)} default answer "" with hidden answer with title ${appleText(title)} buttons {${appleText(cancel)}, ${appleText(saveWord)}} default button 2 cancel button 1 giving up after ${QUESTION_S}`,
        'if gave up of answer then return ""',
        'return text returned of answer',
      ]);
    }
    return asker() === 'zenity'
      ? run('zenity', ['--password', `--title=${question}`, `--timeout=${QUESTION_S}`], { timeoutMs: (QUESTION_S + 10) * 1000 })
      : run('kdialog', ['--title', title, '--password', question], { timeoutMs: QUESTION_S * 1000 });
  };
  const addFromDialog = async () => {
    if (await mode() === 'typed') throw new KeyError('no-window');
    refuseDebugger();
    check(); // before anybody looks for a key to paste
    const { code, out } = await askForKey();
    if (code === null) throw new KeyError('no-window');
    if (code !== 0) throw new KeyError('refused');
    if (!out.trim()) throw new KeyError('no-answer');
    try { return await save(out.trim()); } catch (e) {
      // the window was where the owner looked last, so the reason is said there too
      if (e.code === 'key-used') await tell(i18n.translate(language, 'credit.keyUsed', { project: e.project }));
      throw e;
    }
  };
  const tell = async (text) => {
    if (platform === 'darwin') await windowOf([`display dialog ${appleText(text)} with title ${appleText(title)} buttons {"OK"} default button 1 with icon caution giving up after ${QUESTION_S}`]);
    else if (asker() === 'zenity') await run('zenity', ['--warning', '--no-markup', `--title=${title}`, `--text=${text}`, `--timeout=${QUESTION_S}`], { timeoutMs: (QUESTION_S + 10) * 1000 });
    else await run('kdialog', ['--title', title, '--sorry', text], { timeoutMs: QUESTION_S * 1000 });
  };

  const hasWindow = () => Boolean(platform === 'darwin' ? programs.osascript : asker());
  const confirm = async (question, yes) => {
    const cancel = i18n.translate(language, 'credit.window.cancel');
    const { code, out } = platform === 'darwin'
      ? await windowOf([`set answer to display dialog ${appleText(question)} with title ${appleText(title)} buttons {${appleText(cancel)}, ${appleText(yes)}} default button 1 cancel button 1 with icon caution giving up after ${QUESTION_S}`, 'if gave up of answer then return ""', 'return "yes"'])
      : asker() === 'zenity'
        ? await run('zenity', ['--question', '--no-markup', '--default-cancel', `--title=${title}`, `--text=${question}`, `--ok-label=${yes}`, `--cancel-label=${cancel}`, `--timeout=${QUESTION_S}`], { timeoutMs: (QUESTION_S + 10) * 1000 })
        : await run('kdialog', ['--title', title, '--warningcontinuecancel', question, '--continue-label', yes], { timeoutMs: QUESTION_S * 1000 });
    if (code === null) throw new KeyError('no-window');
    if (code !== 0) throw new KeyError('refused');
    if (platform === 'darwin' && out.trim() !== 'yes') throw new KeyError('no-answer');
  };

  const readAfterYes = async (question, yes) => {
    refuseDebugger();
    check();
    const { saved, since, mode: now } = await status();
    const forget = () => owner().free(since);
    if (!saved) throw new KeyError('no-key');
    const account = owner().account(owner().held()?.slot);
    // this look asks nothing: no question for a key that is gone
    if (now === 'keychain' && (await run('security', ['find-generic-password', ...itemOf(account)])).code === NOT_FOUND) { forget(); throw new KeyError('no-key'); }
    await confirm(question, yes);
    refuseDebugger(); // the window can stay open for two minutes
    const read = now === 'keychain'
      ? await run('security', ['find-generic-password', ...itemOf(account), '-w'], { timeoutMs: QUESTION_S * 1000 })
      : await run('secret-tool', ['lookup', ...secretOf(account)]);
    if (now === 'keychain' ? read.code === NOT_FOUND : read.code === 1 && read.quiet) { forget(); throw new KeyError('no-key'); }
    if (read.code === null) throw new KeyError('no-answer');
    if (read.code !== 0) throw new KeyError('refused');
    const key = read.out.trim();
    if (keyProblem(key)) throw new KeyError('bad-key');
    return key;
  };

  return { mode, status, check, isGone, isCurrent, takeTyped, countTag, addFromDialog, save, remove, hasWindow, confirm, readAfterYes };
};

module.exports = { createConsoleKey, keyProblem, KeyError, SERVICE };
