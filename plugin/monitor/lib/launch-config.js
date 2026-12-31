// The Claude desktop app can show a local page in its built-in browser pane, beside the chat. It reads the pages it may open from
// <project>/.claude/launch.json. This adds one entry there for the project's monitor: a url and no command, so the pane attaches to
// the server `start` already runs and never starts one itself. Other entries in the file are never changed. No dependencies.
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');

const { leadsOutside } = require('./config');
const { readPlainFile } = require('./project-file');
const LAUNCH_RELATIVE_PATH = path.join('.claude', 'launch.json');
const LAUNCH_VERSION = '0.0.1';
const { withEntry } = require('./launch-layout');
const ENTRY_NAMES = ['monitor', 'agentdesk']; // the first name that is free, or that already is our entry

// 127.0.0.1, not localhost: the server listens on IPv4 loopback only, and localhost can resolve to ::1 first.
const monitorUrl = (port) => `http://127.0.0.1:${port}`;
// An entry that only attaches to a page (no command of its own) is one this function may have written and may update.
const attachesOnly = (entry) => !entry.runtimeExecutable && !entry.runtimeArgs && !entry.command && !entry.program;

// The shape written here: only name, url and port, a bare local address (an older version wrote localhost), and `port` the same as in it.
// A user's own entry can look just so, so its port must also be one this project's monitor is known to have used. Any other is the user's.
const isOurs = (entry, knownPorts) => {
  const local = /^http:\/\/(127\.0\.0\.1|localhost):(\d+)$/.exec(entry.url);
  if (!local || Object.keys(entry).some((key) => !['name', 'url', 'port'].includes(key))) return false;
  return Number(local[2]) === entry.port && knownPorts.includes(entry.port);
};

const blocked = (file, done, error) => ({ file, name: '', changed: false, blocked: true, skipped: `${LAUNCH_RELATIVE_PATH} could not be ${done} (${error.code})` });

// Returns { file, name, changed, skipped }: name is the entry to open ('' when nothing could be added), skipped says why not.
// blocked: the system would not let the file be read or written (the command sandbox protects it), so a later `start` can add it.
// Never throws for that: the setup and the start go on without the entry.
// usedPort: the port (or ports) this project's monitor is known to have used: its record in the state folder, the computer's port list.
const ensureLaunchEntry = ({ root, port, usedPort }) => {
  const file = path.join(root, LAUNCH_RELATIVE_PATH);
  const url = monitorUrl(port);
  let launch = { version: LAUNCH_VERSION, configurations: [] };
  let existed = false;
  let text = '';
  let mark = ''; // a Windows editor's mark (BOM) at the start: kept when the file is written back
  if (leadsOutside(root, file)) return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} leads outside the project through a symlink; left as it is` };
  try {
    // as written, \r\n kept: the entry is put into the owner's own layout
    text = String(readPlainFile(file, { asWritten: true }));
    if (text.startsWith('\uFEFF')) { mark = '\uFEFF'; text = text.slice(1); }
    launch = JSON.parse(text);
    existed = true;
  } catch (e) {
    if (e instanceof SyntaxError) return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} is not valid JSON; left as it is` };
    if (e.code !== 'ENOENT') return blocked(file, 'read', e);
  }
  if (!launch || typeof launch !== 'object' || Array.isArray(launch)) return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} is not a JSON object; left as it is` };
  if (launch.configurations !== undefined && !Array.isArray(launch.configurations)) return { file, name: '', changed: false, skipped: `"configurations" in ${LAUNCH_RELATIVE_PATH} is not a list; left as it is` };
  const entries = launch.configurations || [];

  // already there, under any name: an entry that attaches to this very url
  const same = entries.find((entry) => entry && attachesOnly(entry) && entry.url === url);
  if (same) return { file, name: String(same.name || ''), changed: false, skipped: '' };

  const entry = (name) => ({ name, url, port });
  for (const name of ENTRY_NAMES) {
    const at = entries.findIndex((candidate) => candidate && candidate.name === name);
    if (at >= 0 && !isOurs(entries[at], [port].concat(usedPort))) continue; // somebody's own entry: never replaced
    const configurations = entries.slice();
    if (at >= 0) configurations[at] = { ...entries[at], ...entry(name) }; // our older entry (the port changed)
    else configurations.push(entry(name));
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const next = { ...(existed ? launch : { version: LAUNCH_VERSION }), configurations };
      // the user's own layout is kept: only the entry's text is put in or changed. Written anew when that cannot be done exactly.
      const edited = existed ? withEntry(text, { at, entry: configurations[at >= 0 ? at : configurations.length - 1] }) : '';
      let kept = false;
      try { kept = Boolean(edited) && isDeepStrictEqual(JSON.parse(edited), next); } catch { /* written anew */ }
      fs.writeFileSync(file, mark + (kept ? edited : `${JSON.stringify(next, null, 2)}\n`));
    } catch (e) { return blocked(file, 'written', e); }
    return { file, name, changed: true, skipped: '' };
  }
  return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} already has entries named ${ENTRY_NAMES.join(' and ')} of your own; none was changed` };
};

// The name of the entry that opens this project's monitor, or '' when the file has none. Reads only.
const findLaunchEntry = ({ root, port }) => {
  try {
    const launch = JSON.parse(readPlainFile(path.join(root, LAUNCH_RELATIVE_PATH)));
    const found = (launch.configurations || []).find((entry) => entry && attachesOnly(entry) && entry.url === monitorUrl(port));
    return found ? String(found.name || '') : '';
  } catch { return ''; }
};

module.exports = { ensureLaunchEntry, findLaunchEntry, monitorUrl, LAUNCH_RELATIVE_PATH };
