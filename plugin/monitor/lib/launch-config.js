// The Claude desktop app can show a local page in its built-in browser pane, beside the chat. It reads the pages it may open from
// <project>/.claude/launch.json. This adds one entry there for the project's monitor: a url and no command, so the pane attaches to
// the server `agentdesk start` already runs and never starts one itself. Other entries in the file are never changed. No dependencies.
const fs = require('fs');
const path = require('path');

const { leadsOutside } = require('./config');
const LAUNCH_RELATIVE_PATH = path.join('.claude', 'launch.json');
const LAUNCH_VERSION = '0.0.1';
const ENTRY_NAMES = ['monitor', 'agentdesk']; // the first name that is free, or that already is our entry

// 127.0.0.1, not localhost: the server listens on IPv4 loopback only, and localhost can resolve to ::1 first.
const monitorUrl = (port) => `http://127.0.0.1:${port}`;
// An entry that only attaches to a page (no command of its own) is one this function may have written and may update.
const attachesOnly = (entry) => !entry.runtimeExecutable && !entry.runtimeArgs && !entry.command && !entry.program;

// Returns { file, name, changed, skipped }: name is the entry to open ('' when nothing could be added), skipped says why not.
const ensureLaunchEntry = ({ root, port }) => {
  const file = path.join(root, LAUNCH_RELATIVE_PATH);
  const url = monitorUrl(port);
  let launch = { version: LAUNCH_VERSION, configurations: [] };
  let existed = false;
  if (leadsOutside(root, file)) return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} leads outside the project through a symlink; left as it is` };
  try {
    launch = JSON.parse(fs.readFileSync(file, 'utf8'));
    existed = true;
  } catch (e) {
    if (e.code !== 'ENOENT') return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} is not valid JSON; left as it is` };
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
    if (at >= 0 && !attachesOnly(entries[at])) continue; // somebody's own entry with a command: never replaced
    const configurations = entries.slice();
    if (at >= 0) configurations[at] = { ...entries[at], ...entry(name) }; // our older entry (the port changed)
    else configurations.push(entry(name));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ ...(existed ? launch : { version: LAUNCH_VERSION }), configurations }, null, 2)}\n`);
    return { file, name, changed: true, skipped: '' };
  }
  return { file, name: '', changed: false, skipped: `${LAUNCH_RELATIVE_PATH} already has entries named ${ENTRY_NAMES.join(' and ')} with their own commands; none was changed` };
};

// The name of the entry that opens this project's monitor, or '' when the file has none. Reads only.
const findLaunchEntry = ({ root, port }) => {
  try {
    const launch = JSON.parse(fs.readFileSync(path.join(root, LAUNCH_RELATIVE_PATH), 'utf8'));
    const found = (launch.configurations || []).find((entry) => entry && attachesOnly(entry) && entry.url === monitorUrl(port));
    return found ? String(found.name || '') : '';
  } catch { return ''; }
};

module.exports = { ensureLaunchEntry, findLaunchEntry, monitorUrl, LAUNCH_RELATIVE_PATH };
