// What the hook recorder (hooks/record-agent.js) tells the main session at its start: the SessionStart text and what it looks up for it.
const net = require('net');
const { keepRecords, noteProcess, readBinding } = require('./session-binding');
const { isTakeoverPending, TAKEOVER_NOTE } = require('./takeover');
const { cliCommand, shownPath } = require('./cli-command');
const { plainName, oneWord } = require('./plain-name');
const { staleServerNote, olderPluginNote } = require('./server-version');
const { isCoordinatorSession, TYPED_WORDS } = require('./coordinator-role');
const { roleWithLanguage } = require('./reply-language');
const { hostWords } = require('./credit-host-file');
const { findLaunchEntry } = require('./launch-config');
const { noteClaudeCode } = require('./claude-code');
const { stopRefusal } = require('./platform');

const SERVER_PROBE_MS = 400;

// Does anything listen on the project's port? Resolves true / false within SERVER_PROBE_MS (a hook must stay fast).
const serverListening = (port) => new Promise((resolve) => {
  let socket;
  try { socket = net.connect({ host: '127.0.0.1', port }); } catch { resolve(false); return; } // a port that is no number in range throws at once
  const answer = (up) => { socket.destroy(); resolve(up); };
  socket.setTimeout(SERVER_PROBE_MS, () => answer(false));
  socket.once('connect', () => answer(true));
  socket.once('error', () => answer(false));
});

// Where the desktop app's browser pane finds the page. The name comes from a file of the project: one that is not a single word is not said. A bound session's folder has another project's launch.json.
const browserPaneNote = (config) => {
  const entry = config.openInBrowser && !config.bound ? oneWord(findLaunchEntry(config)) : '';
  return entry ? `The Claude desktop app's browser pane knows the page as "${entry}" (.claude/launch.json).` : '';
};

// Told to the main session at its start (and again after a compaction, when the watcher is gone): facts about the monitor, and how the owner's
// clicks and answers arrive. How to work is not said here: that is /agentdesk:start and the coordinator skill, which the user asks for.
const boundNote = (config) => `This session is bound to the coordinator monitor "${plainName(config.name)}" on http://127.0.0.1:${config.port} (project: ${shownPath(config.root)}, state: ${shownPath(config.stateDir)}), with \`bind\`; the monitor of the folder it is open in is not used. Everything of this session goes to the bound one: agents, cards, clicks, the end-of-turn check, the MCP tools and the AgentDesk command. Run \`backlog\` commands in ${shownPath(config.repo)}. Only when the user asks: \`${cliCommand('unbind')}\` goes back to the folder's monitor (it writes one small file under ~/.agentdesk, so the command sandbox may block it: then run it outside the sandbox, and tell the user which command and why).`;
// After /clear or a branch the same window is a new session, and a binding belongs to one session.
const leftBinding = (event) => {
  const before = noteProcess(process.env.CLAUDE_PID, event.session_id);
  keepRecords(event.session_id);
  if (!before || !['clear', 'fork'].includes(event.source)) return '';
  try {
    const old = readBinding(before);
    const now = readBinding(event.session_id);
    return old && old.config && !now ? `The session in this window before this one was bound to the monitor of ${shownPath(old.root)}. This is a new session and is not bound: if the user still wants that monitor here, ask, then run \`${cliCommand(`bind ${shownPath(old.root)}`)}\`.` : '';
  } catch { return ''; }
};

const sessionContext = (config, serverUp, oldServer = '', left = '', withRole = false, pane = '', takeover = false) => [
  config.bound ? boundNote(config) : `This project has a coordinator monitor: "${plainName(config.name)}" on http://127.0.0.1:${config.port} (state: ${shownPath(config.stateDir)}).`,
  ...(left ? [left] : []),
  serverUp ? 'Its port answers, so the server should be running.' : `Its server is NOT running right now (nothing listens on port ${config.port}), so the page does not open; /agentdesk:start starts it.`,
  ...(oldServer ? [oldServer] : []),
  'The plugin records subagents on it by itself.',
  ...(stopRefusal() ? [`On this system the gate does not start (${stopRefusal()}), so the kill and checkout guards of a running gate are off: they refuse nothing here.`] : []),
  `The owner's clicks on the page reach this session only while a watcher runs in it: \`${cliCommand('watch --once')}\` with Bash run_in_background: true (the Monitor tool would stop it after 30 minutes). It exits after each batch of clicks, which notifies the session, and the next batch needs a new run once the requests are picked. A new session, or one after a compaction, has no watcher yet. The plugin says so at the next prompt or at the end of a turn when no watcher is alive, a click is pending, or a question to the owner has no card.`,
  // The typed-words rule is said once: in the fifth role line when the role lines come with this note, else here in the same words.
  `A question to the owner goes on a card of the page: monitor_decision_create for a choice, monitor_user_action_open for a step or a typed answer.${withRole ? '' : ` A click there approves nothing that needs typed words: ${TYPED_WORDS}.`} The tasks that can start are under \`next\` in monitor_status.`,
  ...(pane ? [pane] : []),
  ...(takeover ? [TAKEOVER_NOTE] : []),
  `The AgentDesk command is \`${cliCommand('<command>')}\`, run from ${config.bound ? 'any folder in this session' : 'the project'}; there is no \`agentdesk\` on the PATH, so \`agentdesk <command>\` in this project's notes means that one.`,
  'How to coordinate work with the monitor is in the agentdesk:coordinator skill; /agentdesk:start starts the monitor and follows it. The project\'s CLAUDE.md wins over both, except on what needs the owner\'s typed words.',
].join(' ');

// The whole text for one start. A failure of one part is logged and does not take the rest with it. `left` is leftBinding's answer.
const sessionStartText = async (config, event, left, logFailure) => {
  try { noteClaudeCode(config.stateDir); } catch (error) { logFailure(config, 'SessionStart', error); }
  const serverUp = await serverListening(config.port);
  let oldServer = '';
  // Its own failure must not take the rest of the text with it.
  try { if (serverUp) oldServer = await staleServerNote(config, event.session_id || 'session') || await olderPluginNote(config, event.session_id || 'session'); } catch (error) { logFailure(config, 'SessionStart', error); }
  let host = '';
  try { host = hostWords(config.root); } catch (error) { logFailure(config, 'SessionStart', error); }
  if (host) host = `A credit host is ${host}${serverUp ? '' : '. No monitor is there, so nobody sees its work on the page'}.`;
  const part = (read, fallback) => { try { return read(); } catch (error) { logFailure(config, 'SessionStart', error); return fallback; } };
  const role = part(() => (isCoordinatorSession(config, event) ? roleWithLanguage(config) : ''), '');
  const pane = part(() => browserPaneNote(config), '');
  const takeover = part(() => isTakeoverPending(config), false);
  return `${role ? `${role}\n\n` : ''}${sessionContext(config, serverUp, [oldServer, host].filter(Boolean).join(' '), left, Boolean(role), pane, takeover)}`;
};

module.exports = { leftBinding, sessionStartText };
