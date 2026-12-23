// The keys .claude/monitor.json may hold, and the ones in a file that AgentDesk does not know. A misspelled key has no effect, and
// nothing said so: `init`, `start` and `status` now do, in one line. It is never an error. test/config-keys.test.js keeps this list in
// step with docs/REFERENCE.md and lib/config.js. No dependencies.
const { nearestWord } = require('./nearest-word');

const LANE = { command: 1, usualSeconds: 1, explain: 1, requiresScript: 1, planCommand: 1 };
const SWITCH = { enabled: 1 };
// 1: a value, looked at no further (its own check is in lib/config.js, or its keys are the user's: "pricing" holds model names).
const KNOWN = {
  name: 1, title: 1, port: 1, language: 1, root: 1, repo: 1, backlogDir: 1, worktreesDir: 1, mainBranch: 1, stateDir: 1, archiveDir: 1,
  openInBrowser: 1, notifications: 1, remoteHosts: 1, protectedPorts: 1, permanentWorktrees: 1, pricing: 1,
  gate: { lanes: { fast: LANE, full: LANE }, testDir: 1, testNames: 1, timeoutSeconds: 1, streamEvents: 1, jobCommands: 1, killGuard: 1, checkoutGuard: 1 },
  deploy: { backupPattern: 1 },
  janitor: { enabled: 1, unscopedKinds: 1, mainCheckoutGateOnly: 1, fixtureScripts: 1, nextLauncherScripts: 1, plumbingScripts: 1, disposableIgnored: 1 },
  requests: { staleAfterHours: 1 },
  ownerSteps: { enabled: 1, verbs: 1, skipVerbs: 1 },
  closingCheck: { enabled: 1, verbs: 1, skipVerbs: 1 },
  dispatchReminder: SWITCH, coordinatorReminders: SWITCH, net: SWITCH,
  usage: { enabled: 1, pricesFile: 1 },
  scheduler: { mode: 1, maxHeavy: 1, loadStart: 1 },
  pages: { map: 1 },
};
// Keys of older versions: they do nothing any more, and a config that still has them is no mistake (docs/REFERENCE.md).
const RETIRED = new Set(['intervalSeconds', 'loadHard', 'maxGates', 'batchMax', 'timeCapMs', 'impact', 'budget', 'costPerRun', 'areaPaths', 'learning'].map((key) => `scheduler.${key}`));
const IS_COMMENT = /^(?:\$schema$|\/\/|_|#)/; // JSON has no comments, so people write them as keys

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// [{ key: 'gate.killgard', near: 'gate.killGuard' }]; near is '' when nothing known looks like it.
const unknownKeys = (raw, known = KNOWN, prefix = '') => Object.keys(raw).flatMap((name) => {
  const key = `${prefix}${name}`;
  if (IS_COMMENT.test(name) || RETIRED.has(key)) return [];
  if (!Object.hasOwn(known, name)) { const near = nearestWord(name, Object.keys(known)); return [{ key, near: near && `${prefix}${near}` }]; }
  return isObject(known[name]) && isObject(raw[name]) ? unknownKeys(raw[name], known[name], `${key}.`) : [];
});

const MAX_NAMED = 5;
const shown = (text) => JSON.stringify(text.replace(/[\p{Cf}\p{Zl}\p{Zp}\u007f-\u009f]/gu, '').slice(0, 60)); // one line that reads as it is, whatever the file holds
// One line for a terminal, or ''.
const unknownKeysLine = (found) => {
  if (!found.length) return '';
  const names = found.slice(0, MAX_NAMED).map(({ key, near }) => `${shown(key)}${near ? ` (did you mean ${shown(near)}?)` : ''}`);
  const more = found.length > MAX_NAMED ? ` and ${found.length - MAX_NAMED} more` : '';
  return `note: monitor.json has ${found.length === 1 ? 'a key' : 'keys'} AgentDesk does not know, without effect: ${names.join(', ')}${more}`;
};

module.exports = { unknownKeys, unknownKeysLine, KNOWN };
