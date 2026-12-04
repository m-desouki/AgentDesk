// What the end of a session transcript (.jsonl) says about the current turn: the tool calls made in it, the last thing the
// assistant wrote, and the background-task notifications that arrived. Only the tail of the file is read (a coordinator's
// transcript grows past 100 MB); a line cut by the read simply fails to parse. No dependencies.
const fs = require('fs');

const TAIL_BYTES = 1024 * 1024;

const readTail = (file, bytes = TAIL_BYTES) => {
  if (!file) return '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const length = Math.min(size, bytes);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      return buffer.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
};

const parseLines = (text) => {
  const entries = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try { const entry = JSON.parse(line); if (entry && typeof entry === 'object') entries.push(entry); } catch { /* cut or foreign line */ }
  }
  return entries;
};

const blocksOf = (entry) => {
  const content = entry && entry.message && entry.message.content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter((block) => block && typeof block === 'object') : [];
};

// A message that starts a turn: a prompt from the owner or a background-task notification. Tool results come back as
// "user" entries too, and the harness adds meta entries; neither starts a turn.
const startsTurn = (entry) => {
  if (!entry || entry.type !== 'user' || entry.isMeta || entry.isSidechain) return false;
  const blocks = blocksOf(entry);
  return blocks.length > 0 && !blocks.some((block) => block.type === 'tool_result');
};

// The entries of the current turn (everything after the last turn start), the main session's own only.
const currentTurn = (entries) => {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) if (startsTurn(entries[i])) { start = i + 1; break; }
  return entries.slice(start).filter((entry) => !entry.isSidechain);
};

const toolUsesOf = (entries) => entries.filter((entry) => entry.type === 'assistant').flatMap((entry) => blocksOf(entry).filter((block) => block.type === 'tool_use'));

const lastAssistantTextOf = (entries) => {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].type !== 'assistant') continue;
    const text = blocksOf(entries[i]).filter((block) => block.type === 'text').map((block) => block.text || '').join('\n').trim();
    if (text) return text;
  }
  return '';
};

// <task-notification> blocks in the text: { taskId, status, exitCode } per background task (the last one wins).
const INSIDE = '(?:(?!</task-notification>|<task-id>)[\\s\\S])'; // never runs into the next notification
const NOTIFICATION = new RegExp(`<task-id>([\\w-]+)</task-id>${INSIDE}{0,1500}?<status>(\\w+)</status>(?:${INSIDE}{0,600}?exit code (-?\\d+))?`, 'g');
const taskNotifications = (text) => {
  const found = new Map();
  // the transcript holds the notification as a JSON string: newlines and quotes are escaped there
  const plain = String(text).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  for (const match of plain.matchAll(NOTIFICATION)) found.set(match[1], { taskId: match[1], status: match[2], exitCode: match[3] === undefined ? null : Number(match[3]) });
  return found;
};

module.exports = { readTail, parseLines, currentTurn, toolUsesOf, lastAssistantTextOf, taskNotifications, startsTurn };
