// What the record says about tasks, agents, the gate and the Console credit (TASK-539), for the session guard (hooks/session-guard.js):
//   snapshotOf    a few lines for the coordinator at each owner prompt;
//   claimsIn      the lines of its last message that give TASK-n a state word;
//   mismatchOf    whether the record shows such a claim to be false.
// The owner minds a false block far more than a missed one, so every doubt is silence: a claim counts only when the state word stands
// right beside the id and ends the clause, in a line with no question or quote and a sentence with no negation, condition or word about
// another time; and it is
// called false only on positive evidence (an unmerged branch, an agent at work, a failed gate, a run that stopped). No dependencies.
const path = require('path');
const { execFileSync } = require('child_process');
const { readStateJsonOr } = require('./state-file');
const { readTasks } = require('./status-reminder');
const { tasksOf } = require('./agent-tasks');
const { isJob } = require('./job-host');
const { readChecks } = require('./gate-result');
const { readCredit } = require('./credit-spend');
const { WORDS, WORD, UNSURE_EN, UNSURE_AR, STAGE, MARK, GATE_OF, AFTER, TAIL, ENDS, CLAUSE_END, SENTENCES } = require('./state-claims-data');

const rowsOf = (config) => Object.values(readStateJsonOr(path.join(config.stateDir, 'agents.json'), {}) || {}).filter((row) => row && typeof row === 'object');
const checksOf = (config) => readChecks(readStateJsonOr(path.join(config.stateDir, 'checks.json'), {}));
const timeOf = (at) => Date.parse(at || '') || 0;

// ---- the snapshot ----
const SNAPSHOT_HEAD = 'AgentDesk record now:';
const MAX_NAMED = 5;
const namesOf = (ids) => `${ids.slice(0, MAX_NAMED).join(', ')}${ids.length > MAX_NAMED ? ` +${ids.length - MAX_NAMED} more` : ''}`;
const agoText = (ms) => {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 120) return `${minutes} min ago`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};
const byNumber = (one, other) => one.localeCompare(other, 'en', { numeric: true });

const progressLine = (config) => {
  const ids = [...readTasks(path.join(config.backlogDir, 'tasks')).values()].filter((task) => task.status === 'In Progress').map((task) => task.id).sort(byNumber);
  return ids.length ? `In Progress: ${namesOf(ids)}.` : '';
};
const agentsLine = (config) => {
  const working = rowsOf(config).filter((row) => row.status === 'working' && !isJob(row));
  if (!working.length) return '';
  const ids = [...new Set(working.flatMap(tasksOf))].sort(byNumber);
  return `Agents working: ${working.length}${ids.length ? ` (${namesOf(ids)})` : ''}.`;
};
const gateLine = (config, now) => {
  const last = Object.entries(checksOf(config)).filter(([, check]) => check && check.result)
    .map(([id, check]) => ({ id, result: String(check.result).slice(0, 12), at: timeOf(check.finishedAt) || timeOf(check.startedAt) }))
    .filter((check) => check.at).sort((one, other) => other.at - one.at)[0];
  if (!last) return '';
  return `Last gate: ${last.id.slice(0, 20)} ${last.result}${last.result === 'running' ? ', started' : ''} ${agoText(now - last.at)}.`;
};
const creditLine = (config) => {
  const record = readCredit(config.root);
  if (record.problem) return '';
  if (record.stopped && record.stopped !== 'owner') return `Console credit: stopped (${String(record.stopped).slice(0, 30)}).`;
  if (!record.enabled) return 'Console credit: off.';
  return `Console credit: on${Number.isFinite(record.leftUsd) ? `, $${record.leftUsd.toFixed(2)} left` : ''}.`;
};
// '' when the record has nothing under way and nothing from a gate. A part that cannot be read is left out.
const snapshotOf = (config, now = Date.now()) => {
  const part = (read) => { try { return read(); } catch { return ''; } };
  const parts = [part(() => progressLine(config)), part(() => agentsLine(config)), part(() => gateLine(config, now))].filter(Boolean);
  if (!parts.length) return '';
  return [SNAPSHOT_HEAD, ...parts, part(() => creditLine(config))].filter(Boolean).join(' ');
};

// ---- the claims ----
const stateOf = (word) => Object.keys(WORDS).find((state) => new RegExp(`^(?:${WORDS[state]})$`, 'iu').test(word));

const HARAKAT = /[\u064B-\u0652\u0640]/g;
const QUOTED = /«[^«»]*»|“[^“”]*”|"[^"]*"|`[^`]*`|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu;

const ID = /(?<![\p{L}\p{N}_/.-])TASK-\d+(?:\.\d+)*(?![\p{L}\p{N}_/-]|\.\d)/giu;
const BEFORE = new RegExp(`^\\s*${MARK}(${GATE_OF})?$`, 'iu');
const VERB_FIRST = new RegExp(`^\\s*${MARK}(${WORD})\\s+$`, 'iu');
const MAX_LINE = 1000;
const MAX_CLAIMS = 8;

const clauseBefore = (text) => {
  let from = 0;
  for (const match of text.matchAll(CLAUSE_END)) from = match.index + match[0].length;
  return text.slice(from);
};

const claimOfMatch = (line, match) => {
  const before = clauseBefore(line.slice(0, match.index));
  const after = line.slice(match.index + match[0].length);
  const plain = BEFORE.exec(before);
  const said = AFTER.exec(after);
  let word = ''; let gate = false; let rest = '';
  if (plain && said) { word = said[2]; gate = Boolean(plain[1] || said[1]); rest = after.slice(said[0].length); }
  else {
    const first = VERB_FIRST.exec(before);
    if (!first) return null;
    word = first[1]; rest = after;
  }
  const state = stateOf(word);
  // "done" must end the line: "done, the review runs" is a hand-over, not a finished task
  if (!state || !(state === 'done' ? ENDS : TAIL).test(rest)) return null;
  return { id: match[0].toUpperCase(), state, gate, word };
};

// [{ id, state: 'merged' | 'done' | 'passed' | 'running', gate, word }], one for each id and state.
const claimsIn = (message) => {
  const text = String(message || '').replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n');
  const found = new Map();
  for (const raw of text.split('\n')) {
    let line = raw.trim().slice(0, MAX_LINE);
    if (!line || /^(?:>|\||#)/.test(line) || /[?\u061F]/.test(line)) continue;
    line = line.replace(QUOTED, ' § ').replace(/\*+|__|~~/g, '').replace(HARAKAT, '');
    const staged = STAGE.test(line);
    for (const sentence of line.split(SENTENCES)) {
      if (UNSURE_EN.test(sentence) || UNSURE_AR.test(sentence)) continue;
      for (const match of sentence.matchAll(ID)) {
        const claim = claimOfMatch(sentence, match);
        if (claim && !(staged && (claim.state === 'done' || claim.state === 'passed'))) found.set(`${claim.id} ${claim.state}`, claim);
        if (found.size >= MAX_CLAIMS) return [...found.values()];
      }
    }
  }
  return [...found.values()];
};

// ---- against the record ----
const GIT_MS = 2000;
const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: GIT_MS, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 });
const numberIn = (id) => id.replace(/^TASK-/i, '').replace(/\./g, '\\.');

// { merged, unmerged }: a merge of the task stands on the main branch; a branch of the task holds commits the main branch does not.
// Throws when git cannot say, and then nothing is judged.
const mergeFacts = (config, id) => {
  const main = `refs/heads/${config.mainBranch || 'main'}`;
  const number = numberIn(id);
  const isMerge = new RegExp(`^Merge (?:(?:remote-tracking )?branch ')?(?:task[-/])?(?:TASK-)?${number}(?![\\d.])(?!.* into (?!(?:main|master)\\b))`, 'i');
  const merged = git(config.repo, ['log', main, '--format=%s', '-i', '--grep=^Merge ', '--max-count=3000']).split('\n').some((subject) => isMerge.test(subject));
  if (merged) return { merged: true, unmerged: false };
  const isOwn = new RegExp(`(?:^|/)task[-_/]?(?:TASK-)?${number}(?![\\d.])`, 'i');
  const branches = git(config.repo, ['for-each-ref', 'refs/heads', '--format=%(refname)']).split('\n').filter((ref) => isOwn.test(ref.slice('refs/heads/'.length)));
  return { merged: false, unmerged: branches.some((ref) => Number(git(config.repo, ['rev-list', '--count', `${main}..${ref}`])) > 0) };
};

// What the record holds about one task. background: the running tasks Claude Code names at the end of the turn.
const factsOf = (config, id, { background = [], tasks = readTasks(path.join(config.backlogDir, 'tasks')), rows = rowsOf(config), checks = checksOf(config) } = {}) => {
  const task = tasks.get(id);
  if (!task) return null;
  const names = new RegExp(`(?<![\\w-])${id.replace(/\./g, '\\.')}(?!\\w|\\.\\d)`, 'i');
  const own = rows.filter((row) => tasksOf(row).includes(id));
  const lastSign = (row) => Math.max(timeOf(row.startedAt), timeOf(row.resumedAt), timeOf(row.updatedAt), timeOf(row.endedAt));
  const newest = own.filter((row) => !isJob(row) && !row.sideOf).sort((one, other) => lastSign(other) - lastSign(one))[0];
  const check = checks[id] || null;
  return {
    status: task.status,
    ...mergeFacts(config, id),
    agents: own.filter((row) => row.status === 'working' && !isJob(row)).length,
    active: rows.some((row) => row.status === 'working' && (tasksOf(row).includes(id) || names.test(`${row.note || ''} ${row.command || ''} ${row.step || ''}`)))
      || (background || []).some((one) => names.test(`${one.command || ''} ${one.description || ''}`)),
    lastRun: newest ? newest.status : '',
    gate: check ? String(check.result || '') : '',
    reviewedSince: Boolean(check) && own.some((row) => row.verdict === 'pass' && timeOf(row.verdictAt) > (timeOf(check.finishedAt) || timeOf(check.startedAt))),
  };
};

// What the record shows instead of the claim, or '' when it does not show it to be false.
const mismatchOf = ({ state, gate }, facts) => {
  if (!facts || facts.merged || facts.status === 'Done') return '';
  const status = `its status is "${facts.status}"`;
  if (state === 'merged') return facts.unmerged ? `${status} and its branch holds commits that are not in the main branch` : '';
  if (state === 'done') return ['To Do', 'In Progress'].includes(facts.status) && facts.agents > 0 ? `${status} and ${facts.agents === 1 ? 'an agent still works' : `${facts.agents} agents still work`} on it` : '';
  if (state === 'passed') {
    if (facts.gate === 'failed' && !facts.reviewedSince) return `${status} and its last gate failed`;
    return gate && facts.gate === 'running' ? `${status} and its gate is still running` : '';
  }
  if (facts.active || facts.gate === 'running' || !['failed', 'stopped'].includes(facts.lastRun)) return '';
  return `${status}, nothing works on it now and its last agent ${facts.lastRun === 'failed' ? 'failed' : 'was stopped'}`;
};

// [{ id, state, word, record }]: the claims of the message that the record shows to be false.
const falseClaims = (config, message, { background = [] } = {}) => {
  const claims = claimsIn(message);
  if (!claims.length) return [];
  const read = { background, tasks: readTasks(path.join(config.backlogDir, 'tasks')), rows: rowsOf(config), checks: checksOf(config) };
  return claims.flatMap((claim) => {
    try {
      const record = mismatchOf(claim, factsOf(config, claim.id, read));
      return record ? [{ ...claim, record }] : [];
    } catch { return []; } // what cannot be read is never held against the message
  });
};

const claimsText = (wrong) => `AgentDesk: your message gives a task a state that the record does not show:\n${wrong.map(({ id, word, record }) => `- ${id} "${word}": ${record}.`).join('\n')}\nIf your line is wrong, correct it in one line. If it is right, or meant something else, just end the turn.`;

module.exports = { SNAPSHOT_HEAD, snapshotOf, claimsIn, factsOf, mismatchOf, falseClaims, claimsText };
