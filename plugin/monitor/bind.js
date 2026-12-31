// Binds the Claude Code session this command runs in to a monitor other than its folder's, shows the binding, or undoes it. Only when
// the user asks for it. Nothing has to be restarted: hooks, MCP tools and commands read the binding each time (lib/session-binding.js).
//   bind.js bind <project folder>    everything this session records goes to that project's monitor from now on
//   bind.js bind                     which monitor this session uses, and why
//   bind.js unbind                   back to the monitor of the session's folder
require('./lib/node-version').requireNode();
const fs = require('fs');
const path = require('path');
const { loadConfig, loadConfigIfPresent, otherMonitors, MonitorConfigError } = require('./lib/config');
const { configErrorText } = require('./lib/config-broken');
const { inQuotes, named } = require('./lib/plain-name');
const { sessionIdIn, sessionFile, bindingUnknown, writeBinding, noteProcess } = require('./lib/session-binding');
const { cliCommand, shownPath } = require('./lib/cli-command');
const { envValue, envName } = require('./lib/env-names');
const { stopRefusal } = require('./lib/platform');
const EXIT = require('./lib/exit-codes');
const { isFileError, fileErrorText, isSystemError, systemErrorText } = require('./lib/file-error');
const { readStateJsonOr } = require('./lib/state-file');

class BindInputError extends Error {
  constructor(message, exitCode = EXIT.FAILED) { super(message); this.exitCode = exitCode; }
}

const nameOf = (config) => `${inQuotes(config.name, 80)} (${shownPath(config.root)}, http://127.0.0.1:${config.port})`;

const requireSession = () => {
  const session = sessionIdIn();
  if (!session) throw new BindInputError('a binding belongs to one Claude Code session, and this command was not run by one. Say it to Claude in that session, for example: "bind this session to the monitor of ~/work/other-project"');
  return session;
};

const save = (session, target) => {
  // where the session's folder is: only a guess when the command was run from elsewhere, so the janitor (lib/bound-agents.js) treats this project's own as unknown
  const folder = (() => { try { return loadConfigIfPresent({ session, ignoreBinding: true, env: { ...process.env, AGENTDESK_CONFIG: '', MONITOR_CONFIG: '' } }); } catch { return null; } })();
  try { writeBinding(session, target, process.env, folder ? folder.file : ''); }
  catch (e) {
    if (['EPERM', 'EACCES', 'EROFS'].includes(e.code)) throw new BindInputError(`this command writes one small file under ~/.agentdesk, outside the project, and ${sessionFile(session)} could not be written (${e.code}); nothing was changed. If the command sandbox blocked it, run this one command outside the sandbox, and tell the user which command and why.`);
    throw e;
  }
  noteProcess(process.env.CLAUDE_PID, session, process.env, { create: true });
};

// Rows this session opened on a monitor it leaves: their end is still recorded there.
const openRowsOf = (config, session) => {
  try { return Object.values(readStateJsonOr(path.join(config.stateDir, 'agents.json'), {})).filter((row) => row && row.status === 'working' && row.session === session).map((row) => row.id); }
  catch { return []; }
};
const changedLines = (session, config) => {
  const left = otherMonitors(config, { session }).map((other) => ({ other, rows: openRowsOf(other, session) })).filter(({ rows }) => rows.length);
  return [
    ...left.map(({ other, rows }) => `still working on ${nameOf(other)}: ${rows.slice(0, 20).map((id) => named(id)).join(', ')}${rows.length > 20 ? ` and ${rows.length - 20} more` : ''}. Their end is recorded there; their progress reports will not find them.`),
    'a button watcher this session started before still waits for the clicks of the monitor it was started for: stop that task',
  ];
};

const bind = (folder) => {
  if (stopRefusal()) throw new BindInputError('`bind` is off on Windows for now. Start Claude Code in the folder of the other project instead');
  const session = requireSession();
  if (envValue('AGENTDESK_CONFIG')) throw new BindInputError(`${envName('AGENTDESK_CONFIG')} is set here (${shownPath(envValue('AGENTDESK_CONFIG'))}) and wins over a binding in every command. Remove it from this command, or from the environment, first.`);
  const dir = path.resolve(folder);
  if (!fs.existsSync(dir)) throw new BindInputError(`${shownPath(dir)} does not exist`, EXIT.USAGE);
  const config = loadConfig({ cwd: dir, env: {} });
  save(session, config);
  console.log([
    `this session is now bound to the monitor ${nameOf(config)}`,
    'its agents, cards, clicks, end-of-turn check, MCP tools and AgentDesk commands go there; other sessions are not changed',
    `run \`backlog\` commands in ${shownPath(config.repo)}`,
    ...changedLines(session, config),
    `next: run \`${cliCommand('watch --once')}\` with Bash run_in_background: true, and check that monitor_status answers root ${shownPath(config.root)}`,
    `to undo it: ${cliCommand('unbind')}`,
  ].join('\n'));
};

const show = () => {
  const session = requireSession();
  const hidden = bindingUnknown(session);
  if (hidden) { console.log(hidden); return; }
  const config = loadConfigIfPresent({ session });
  if (!config) console.log('this session is not bound, and its folder has no monitor');
  else if (config.bound) console.log(`this session is bound to the monitor ${nameOf(config)} since ${named(config.bound.at)}, with \`bind\``);
  else console.log(`this session is not bound: it uses the monitor of its folder, ${nameOf(config)}`);
};

const unbind = () => {
  const session = requireSession();
  if (!fs.existsSync(sessionFile(session))) { console.log('this session is not bound; nothing was changed'); return; }
  save(session, null);
  // The binding is gone by now: a folder's config that cannot be used is said beside that, never instead of it.
  let config = null;
  let broken = '';
  try { config = loadConfigIfPresent({ session }); } catch (e) { if (!(e instanceof MonitorConfigError)) throw e; broken = configErrorText(e); }
  const which = broken ? '' : config ? `, ${nameOf(config)}` : ' (it has none)';
  console.log([`this session is no longer bound: it uses the monitor of its folder${which}`, ...(broken ? [broken] : []), ...changedLines(session, config)].join('\n'));
};

const [verb, ...args] = process.argv.slice(2);
try {
  if (args.length > 1 || (verb === 'unbind' && args.length) || (args[0] || '').startsWith('-')) throw new BindInputError(`usage: ${cliCommand('bind [project folder]')}, or ${cliCommand('unbind')}`, EXIT.USAGE);
  if (verb === 'unbind') unbind(); else if (args.length) bind(args[0]); else show();
} catch (e) {
  if (isFileError(e)) { console.error(`agentdesk: ${fileErrorText(e)}`); process.exit(EXIT.FAILED); }
  if (isSystemError(e)) { console.error(`agentdesk: ${systemErrorText(e)}`); process.exit(EXIT.FAILED); }
  if (!(e instanceof BindInputError) && !(e instanceof MonitorConfigError)) throw e;
  console.error(`agentdesk: ${e instanceof MonitorConfigError ? configErrorText(e) : e.message}`);
  process.exit(e instanceof BindInputError ? e.exitCode : EXIT.USAGE); // else no config, or a broken one
}
