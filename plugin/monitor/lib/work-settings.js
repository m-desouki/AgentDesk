// How this project's work is started, as the owner set it on the page: parallel work on or off, how many agents at once, and a pause.
//   <home>/settings/<hash of the project's real path>.json   { project, parallel, agents, paused, pushGuard, at }; 7 agents: agents 6 and isSeven; 9 and 10: agents 8 and above;
//                                        isLimit: true once the owner chose how many agents work at once, by either setting
// <home> is ~/.agentdesk (lib/session-binding.js), never a place in the project: a file that comes with a cloned repository must not
// be able to start agents or to pause. A copy of the project in another folder is another project. Nothing is written before the first
// change. In a pause a task already under way goes on through its review, fixes, gate and merge; only tasks not yet started wait.
// These are facts for the coordinator (monitor_status); nothing here starts or stops an agent. The limit on agents is applied to a
// launch by lib/agent-limit.js. pushGuard is read by the guard's own reader (lib/push-approval.js modeIn), so a file this module does
// not take as a whole keeps its block. No dependencies.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { homeOf, readOwn, writeOwn } = require('./session-binding');
const { isJob } = require('./job-host');
const { withFileLock } = require('./file-lock');
const { modeIn } = require('./push-approval');

// pushGuard: the push guard (lib/push-guard.js): warn (the default, never refuses), block or off.
const PUSH_GUARD_MODES = ['warn', 'block', 'off'];
const DEFAULTS = Object.freeze({ parallel: false, agents: 2, paused: false, pushGuard: 'warn' });
// The clicks that change a setting: their type, and the only targets each one takes.
const ACTIONS = new Map([
  ['set_parallel', new Map([['on', { parallel: true }], ['off', { parallel: false }]])],
  ['set_agents', new Map([2, 3, 4, 5, 6, 7, 8, 9, 10].map((agents) => [String(agents), { agents }]))],
  ['set_pause', new Map([['on', { paused: true }], ['off', { paused: false }]])],
  ['set_push_guard', new Map(PUSH_GUARD_MODES.map((mode) => [mode, { pushGuard: mode }]))],
]);
const isSettingType = (type) => ACTIONS.has(type);
// What the click changes, or undefined when it is not one of the above.
const changeOf = (type, target) => ACTIONS.get(type)?.get(target);
// Block is lowered only by the owner, in a terminal of their own (agentdesk push-guard, decision-273): a click on the page, or a process
// that holds the action token, cannot. changeWorkSettings refuses it too, unless that command says byOwner. The reason the server gives for such a click, or '' when the click may change the setting.
const BLOCK_HELD = 'the push guard is set to block: lower it with agentdesk push-guard warn (or off) in your own terminal';
const refusalOf = (type, target, settings) => (type === 'set_push_guard' && settings.pushGuard === 'block' && target !== 'block' ? BLOCK_HELD : '');

const realPath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
const settingsFile = (root, env = process.env) => {
  const name = crypto.createHash('sha256').update(realPath(root)).digest('hex').slice(0, 32);
  return path.join(homeOf({ ...env, CLAUDE_PROJECT_DIR: root }), 'settings', `${name}.json`);
};
// 1.5.0 and older know no 7: they would drop the whole file, a saved pause too. They read 6 here, and pass over isSeven.
// Likewise 1.8.0 and older know no 9 or 10: they read 8 here, and pass over above.
const toFile = (agents) => {
  if (agents === 7) return { agents: 6, isSeven: true };
  return agents > 8 ? { agents: 8, above: agents } : { agents };
};
const agentsIn = ({ agents, isSeven, above }) => {
  if (agents === 6 && isSeven === true) return 7;
  return agents === 8 && (above === 9 || above === 10) ? above : agents;
};
const isAllowed = ({ parallel, agents, paused }) => typeof parallel === 'boolean' && changeOf('set_agents', String(agents))?.agents === agents && typeof paused === 'boolean';

// readOwn takes a file it cannot see for no file at all. Here that would drop a saved pause without a word (a sandbox that hides the home).
const HIDDEN = ['EACCES', 'EPERM'];
const isUnseen = (file) => { try { fs.lstatSync(file); return false; } catch (e) { return HIDDEN.includes(e.code); } };
// Nor may it be written over: a folder can hide its files and still take a new one.
const refuseUnseen = (file) => {
  try { fs.lstatSync(file); }
  catch (e) { if (HIDDEN.includes(e.code)) throw Object.assign(new Error('the settings saved before cannot be seen from here, so nothing was changed'), { code: e.code }); }
};

// The push guard's mode, by the reader the guard itself uses. file: settingsFile(root), in <home>/settings.
const pushGuardIn = (root, file) => modeIn(path.dirname(path.dirname(file)), root);

// { parallel, agents, paused, pushGuard }, with isSet when the owner has set something, or the defaults with `problem` when the file cannot
// be used (the push guard's mode is then still the one the guard reads). Never throws.
const readWorkSettings = (root, env = process.env) => {
  let file = '';
  try {
    file = settingsFile(root, env);
    const value = readOwn(file);
    if (!value && isUnseen(file)) throw new Error('it cannot be seen from here');
    if (!value) return { ...DEFAULTS };
    if (value.project !== realPath(root) || !isAllowed(value)) throw new Error('it holds something else than these settings');
    // a file of 1.8.0 or older has no pushGuard, and a value this version does not know is the default, which never refuses
    return { parallel: value.parallel, agents: agentsIn(value), paused: value.paused, pushGuard: pushGuardIn(root, file), isSet: true };
  } catch (e) { return { ...DEFAULTS, ...(file ? { pushGuard: pushGuardIn(root, file) } : {}), problem: e.message }; }
};

// Whether the saved settings hold the owner's choice of how many agents work at once, and not only a pause. A file of 1.7.0 or older has no
// isLimit: there only a value that differs from the default shows a choice. False when the file cannot be used.
const LIMIT_KEYS = ['parallel', 'agents'];
const hasLimit = (root, env) => {
  const { isSet, parallel, agents } = readWorkSettings(root, env);
  if (!isSet) return false;
  if (parallel || agents !== DEFAULTS.agents) return true;
  try { return readOwn(settingsFile(root, env))?.isLimit === true; } catch { return false; }
};
// How many agents the owner lets work at once, or 0 when they chose nothing. Never throws.
const agentLimitOf = (root, env = process.env) => {
  if (!hasLimit(root, env)) return 0;
  const { parallel, agents } = readWorkSettings(root, env);
  return parallel ? agents : 1;
};

// One read and write at a time: a click on the page and the command in a terminal may come at once.
const locked = (file, work) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(`${file}.lock`, work, { what: file });
};

// Applies one change. Returns { changed, undo }: undo puts back what this change set and leaves every other setting as it is by then. Throws when
// the file cannot be written, or hides what it holds, or (BLOCK_HELD) the change would lower block and is not byOwner; then nothing has changed.
const changeWorkSettings = (root, change, env = process.env, { byOwner = false } = {}) => {
  const file = settingsFile(root, env);
  refuseUnseen(file);
  const isSame = (settings) => !settings.problem && Object.keys(change).every((key) => settings[key] === change[key]);
  if (isSame(readWorkSettings(root, env))) return { changed: false, undo: () => {} }; // nothing is made for it, not the folder either
  const setsLimit = LIMIT_KEYS.some((key) => key in change);
  const write = ({ parallel, agents, paused, pushGuard }, isLimit) => writeOwn(file, { project: realPath(root), parallel, ...toFile(agents), paused, pushGuard, ...(isLimit ? { isLimit } : {}), at: new Date().toISOString() });
  let before, after, hadLimit;
  const isChanged = locked(file, () => {
    before = readWorkSettings(root, env);
    hadLimit = hasLimit(root, env);
    after = { ...before, ...change };
    if (isSame(before)) return false;
    if (!byOwner && before.pushGuard === 'block' && after.pushGuard !== 'block') throw new Error(BLOCK_HELD);
    write(after, hadLimit || setsLimit);
    return true;
  });
  if (!isChanged) return { changed: false, undo: () => {} };
  const undo = () => (refuseUnseen(file), locked(file, () => {
    refuseUnseen(file);
    const { isSet, problem, ...now } = readWorkSettings(root, env);
    const back = { ...now };
    const isLimit = setsLimit && LIMIT_KEYS.every((key) => now[key] === after[key]) ? hadLimit : hasLimit(root, env);
    for (const key of Object.keys(change)) if (now[key] === after[key]) back[key] = before[key];
    if (!before.isSet && Object.keys(DEFAULTS).every((key) => back[key] === DEFAULTS[key])) fs.rmSync(file, { force: true }); else write(back, isLimit);
  }));
  return { changed: true, undo };
};

// The agents that count: every one at work for this project, reviewers and side jobs too. Not background jobs and gates, not a run on
// the owner's Console credit, which has places of its own, not one that handed its report back and only waits, and not a
// worktree that only shows changes (the rule of the page's Agents cell). workers: the state's list.
const countAgents = (workers) => (workers || []).filter((w) => w && w.active && !w.handedBack && !w.fromWorktree && !w.credit && !isJob({ kind: w.kind, id: w.name }) && !/-wait$/.test(w.name || '')).length;

// The same as short facts for the coordinator (monitor_status, next.room).
const workFacts = (settings, running) => {
  const source = settings.isSet ? 'set on the page' : 'the default';
  return {
    agents: settings.parallel ? `${running} of ${settings.agents} (${source})` : `${running} working; parallel work is off, one task after another (${source})`,
    ...(settings.paused ? { paused: true } : {}),
    ...(settings.pushGuard && settings.pushGuard !== DEFAULTS.pushGuard ? { pushGuard: settings.pushGuard === 'off' ? 'the push guard is off (set on the page or with agentdesk push-guard)' : 'the push guard refuses a push or publish without the owner\'s typed word in that turn (set with agentdesk push-guard)' } : {}),
    ...(settings.problem ? { settings: `the file of the page's settings could not be used (${settings.problem}), these are the defaults` } : {}),
  };
};

// What the button watcher adds to a change, in words.
const CHANGE_WORDS = {
  set_parallel: { on: 'parallel work is on', off: 'parallel work is off: one task after another' },
  set_pause: { on: 'paused: no new task starts, those under way go on', off: 'the pause is lifted' },
  set_push_guard: { warn: 'the push guard warns: a push or publish without the owner\'s typed word in that turn gets a warning, nothing is refused', block: 'the push guard blocks: a push or publish without the owner\'s typed word in that turn is refused', off: 'the push guard is off' },
};
const changeText = (type, target) => (changeOf(type, target) ? CHANGE_WORDS[type]?.[target] || `at most ${target} agents at once` : '');

module.exports = { DEFAULTS, isSettingType, changeOf, refusalOf, BLOCK_HELD, settingsFile, readWorkSettings, changeWorkSettings, agentLimitOf, countAgents, workFacts, changeText };
