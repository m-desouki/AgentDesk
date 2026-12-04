// A subagent that ends its turn while its own background shell (or Monitor) still runs is not finished.
// The harness sends SubagentStop at the end of every turn; the shell's later task notification wakes the agent again. Recording that
// first stop as "done" made the row say "finished" while the agent was only waiting, then back to working (or never, if the resume
// signal was missed). The agent's own transcript tells the truth: a background tool call with no task notification after it is still open.
//   launch:        an assistant tool_use of Bash with run_in_background true, or of Monitor
//   notification:  a transcript line holding <task-notification> with <tool-use-id> and a final <status> (completed, failed, killed, stopped)
// Returns how many of the agent's background tasks are still running. No transcript, or one that cannot be read: 0 (the old behaviour).
const fs = require('fs');

const MAX_BYTES = 32 * 1024 * 1024;
const FINAL_STATUS = /<status>\s*(completed|failed|killed|stopped|cancelled|canceled|error)\s*<\/status>/i;
const NOTIFIED_ID = /<tool-use-id>\s*([\w-]+)\s*<\/tool-use-id>/g;

const launchesIn = (entry) => {
  const content = entry && entry.type === 'assistant' && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
  return content.filter((block) => block && block.type === 'tool_use' && block.id
    && ((block.name === 'Bash' && block.input && block.input.run_in_background === true) || block.name === 'Monitor')).map((block) => block.id);
};

// An agent that has delivered its final report (SubagentHandback) is finished, whatever background tasks it left open.
const HANDBACK_TOOL = 'SubagentHandback';
const handsBack = (entry) => {
  const content = entry && entry.type === 'assistant' && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
  return content.some((block) => block && block.type === 'tool_use' && block.name === HANDBACK_TOOL);
};

const pendingBackgroundTasks = (transcriptPath) => {
  if (!transcriptPath) return 0;
  let text;
  try {
    if (fs.statSync(transcriptPath).size > MAX_BYTES) return 0;
    text = fs.readFileSync(transcriptPath, 'utf8');
  } catch { return 0; }
  const open = new Set();
  for (const line of text.split('\n')) {
    if (!line.includes('tool_use') && !line.includes('task-notification')) continue;
    if (line.includes('task-notification') && FINAL_STATUS.test(line.replace(/\\n/g, ' '))) {
      // one notification per line; the escaped newlines of the JSON string stand between the tags
      for (const m of line.replace(/\\n/g, ' ').matchAll(NOTIFIED_ID)) open.delete(m[1]);
      continue;
    }
    let entry = null;
    try { entry = JSON.parse(line); } catch { continue; }
    for (const id of launchesIn(entry)) open.add(id);
    if (handsBack(entry)) open.clear(); // a later resume that launches more work opens new tasks
  }
  return open.size;
};

module.exports = { pendingBackgroundTasks, handsBack, HANDBACK_TOOL };
