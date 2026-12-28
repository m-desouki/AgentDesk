// The way back from the day archives (lib/archive-agents.js): an agent that is continued after its row moved out gets that row again,
// with its name, task and role. Without it the resumed agent looked new and could take the launch that waits for another agent.
// The state folder is given, not read from a config: the recorder hook may write to another project's monitor.
const fs = require('fs');
const path = require('path');
const { updateJson, writeJsonAtomic } = require('./safe-write');
const { readStateText } = require('./state-file');

const LOOK_BACK_FILES = 30; // every start of a new agent looks here too: the days it can cost are bounded

// { file, rows, key } of the newest day archive that holds the agent's row, or null. One that cannot be read or parsed is passed over.
const findArchived = (stateDir, agentId) => {
  const dir = path.join(stateDir, 'archive');
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => /^agents-before-\d{8}\.json$/.test(name)).sort().slice(-LOOK_BACK_FILES).reverse(); } catch { return null; }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const text = readStateText(file);
      if (!text.includes(agentId)) continue;
      const rows = JSON.parse(text);
      const key = Object.keys(rows).find((id) => rows[id] && rows[id].agentId === agentId);
      if (key) return { file, rows, key };
    } catch { /* the next file */ }
  }
  return null;
};

// Puts the agent's archived row back into agents.json. idFor(row, agents): its id there. The live file is written before the archive
// loses the row, so a failure in between keeps it. A row archived as still working ended long ago: it comes back as stopped.
const restoreArchived = (stateDir, agentId, idFor) => {
  if (!agentId || !findArchived(stateDir, agentId)) return false;
  const agentsFile = path.join(stateDir, 'agents.json');
  let restored = false;
  updateJson(agentsFile, (agents) => {
    const found = findArchived(stateDir, agentId); // read again under the lock: the archive is written under it
    if (!found || Object.values(agents).some((row) => row && row.agentId === agentId)) return;
    const row = found.rows[found.key];
    const id = agents[found.key] ? idFor(row, agents) : found.key;
    agents[id] = { ...row, id, status: row.status === 'working' ? 'stopped' : row.status };
    restored = true;
  });
  if (restored) updateJson(agentsFile, () => {
    const found = findArchived(stateDir, agentId);
    if (!found) return;
    delete found.rows[found.key];
    writeJsonAtomic(found.file, found.rows);
  });
  return restored;
};

module.exports = { restoreArchived };
