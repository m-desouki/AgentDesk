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
const { carriedTasksOf } = require('./task-refs');
const { readTasks } = require('./status-reminder');
const { tasksOf, worksOn } = require('./agent-tasks');
const { isJob } = require('./job-host');
const { readChecks, isQueued } = require('./gate-result');
const { readCredit } = require('./credit-spend');
const { hasLabel, LABEL } = require('./scheduler/rules');
const { isHeld } = require('./scheduler/credit-fit');
const { readReason } = require('./credit-first');
const { translate } = require('./i18n-safe');
const { escapeRegExp } = require('./plain-name');
const { WORDS, WORD, UNSURE_EN, UNSURE_AR, STAGE, MARK, GATE_OF, AFTER, TAIL, ENDS, CLAUSE_END, SENTENCES, HEADER_DOUBT, WORKS, STILL, FAILURE } = require('./state-claims-data');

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
  return `Console credit: on${[Number.isFinite(record.leftUsd) ? `$${record.leftUsd.toFixed(2)} left` : '', placesText(record), unlabelledText(config, record), pastCreditText(config)].filter(Boolean).map((part) => `, ${part}`).join('')}.`;
};
// From the record alone: a run with no outcome is at work. What the server alone knows (results that wait for a review) is not counted.
const placesText = (record) => `${Math.max(0, record.atOnce - record.runs.filter((run) => run && !run.outcome).length)} of ${record.atOnce} places free`;
// A build of a task: an executor's row (a row with no role was one) or a run on Console credit.
const isBuildRow = (row) => !isJob(row) && (row.credit === true || !row.role || row.role === 'executor');
// The open tasks that could start on the credit if they had the label (TASK-659): To Do, no label that holds them, no agent at work on
// them, never run there. A dependency is not looked at. '' when the tasks cannot be read or none is left.
const unlabelledText = (config, record) => {
  try {
    const busy = new Set(rowsOf(config).filter((row) => row.status === 'working' && !isJob(row)).flatMap(tasksOf).map((id) => id.toUpperCase()));
    const tried = (id) => (record.tried || []).some((other) => worksOn({ task: other }, id));
    const count = [...readTasks(path.join(config.backlogDir, 'tasks')).values()]
      .filter((task) => task.status === 'To Do' && !hasLabel(task, LABEL.creditOk) && !isHeld(task))
      .filter((task) => !busy.has(String(task.id).toUpperCase()) && !tried(String(task.id))).length;
    return count ? `${count} open ${count === 1 ? 'task' : 'tasks'} without ${LABEL.creditOk}` : '';
  } catch { return ''; }
};
// Of the last ten first builds on the subscription in agents.json (the earliest build row of each task, when it is not a run on the credit), how many were started with
// [sub: kind: what] past the credit, and of which kinds, most first (TASK-716): "6 of the last 10 … (3 hooks, 2 browser, 1 release)". A reason
// kept before the closed list counts as "no kind". In the project's language; the kinds stay as written. Rows already archived are not
// read. '' when none was.
const LAST_BUILDS = 10;
const pastCreditText = (config) => {
  const first = new Map();
  for (const row of rowsOf(config).filter(isBuildRow).sort((one, other) => timeOf(one.startedAt) - timeOf(other.startedAt))) {
    const [task] = tasksOf(row);
    if (task && !first.has(task.toUpperCase())) first.set(task.toUpperCase(), row);
  }
  // a task first built on the credit has no first build on the subscription: its later fix rounds are not one
  const last = [...first.values()].filter((row) => row.credit !== true).slice(-LAST_BUILDS);
  const kinds = last.filter((row) => typeof row.creditReason === 'string' && row.creditReason).map((row) => readReason(row.creditReason).kind || '');
  if (!kinds.length) return '';
  const counts = [...kinds.reduce((all, kind) => all.set(kind, (all.get(kind) || 0) + 1), new Map())]
    .sort(([one, many], [other, more]) => more - many || (one === '') - (other === '') || one.localeCompare(other));
  const named = counts.map(([kind, n]) => `${n} ${kind || translate(config.language, 'pastCredit.noKind')}`).join(translate(config.language, 'pastCredit.comma'));
  return translate(config.language, 'pastCredit.line', { past: kinds.length, total: last.length, kinds: named });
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
  if (WORKS.test(word) && !(said && STILL.test(said[0]))) return null;
  // "done" must end the line: "done, the review runs" is a hand-over, not a finished task
  if (!state || !(state === 'done' ? ENDS : TAIL).test(rest)) return null;
  return { id: match[0].toUpperCase(), state, gate, word };
};

// [{ id, state: 'merged' | 'done' | 'passed' | 'running', gate, word }], one for each id and state.
const LIST_ITEM = /^(?:[-*+•]|\p{Nd}+[.)]|[✅✔☑🟢❌])\s*/u;
const isDoubt = (text) => HEADER_DOUBT.test(text) || UNSURE_EN.test(text) || UNSURE_AR.test(text);

// The lines that may hold a claim: not those under a header that makes them a plan, a goal or a condition.
const readableLines = (text) => {
  let silent = false; let items = 0;
  return text.split('\n').map((raw) => raw.trim().slice(0, MAX_LINE)).filter((line) => {
    if (!line) { if (items) silent = false; return false; } // a blank line between the header and its first item ends nothing
    const plain = line.replace(/\*+|__|~~/g, '').replace(HARAKAT, '').trim();
    const isHeading = plain.startsWith('#');
    if (isHeading || /[:：]$/.test(plain)) {
      // an item that ends in ":" is still under the header above it
      if (isHeading || !LIST_ITEM.test(plain)) { silent = isDoubt(plain); items = 0; } else if (isDoubt(plain)) silent = true;
      return false;
    }
    if (silent) items += 1;
    return !silent;
  });
};

const claimsIn = (message) => {
  const text = String(message || '').replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n');
  const found = new Map();
  for (const raw of readableLines(text)) {
    let line = raw;
    if (/^(?:>|\|)/.test(line) || /[?\u061F]/.test(line)) continue;
    line = line.replace(QUOTED, ' § ').replace(/\*+|__|~~/g, '').replace(HARAKAT, '');
    const staged = STAGE.test(line);
    const failing = FAILURE.test(line);
    for (const sentence of line.split(SENTENCES)) {
      if (UNSURE_EN.test(sentence) || UNSURE_AR.test(sentence)) continue;
      for (const match of sentence.matchAll(ID)) {
        // a plan or a goal said ahead of the id on its own line ("Left to do, …")
        const claim = HEADER_DOUBT.test(line.slice(0, line.indexOf(sentence) + match.index)) ? null : claimOfMatch(sentence, match);
        if (claim && !(staged && (claim.state === 'done' || claim.state === 'passed')) && !(failing && claim.state === 'passed')) found.set(`${claim.id} ${claim.state}`, claim);
        if (found.size >= MAX_CLAIMS) return [...found.values()];
      }
    }
  }
  return [...found.values()];
};

// ---- against the record ----
const GIT_MS = 2000;
const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: GIT_MS, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024, windowsHide: true });
const numberIn = (id) => escapeRegExp(id.replace(/^TASK-/i, ''));

// { merged, unmerged }. merged: a merge of the task stands on the main branch. unmerged, for the word "merged" alone, only when
// nothing speaks for the work being there: the task has branches of its own name (a credit run's are attempts, not counted), each
// holds a change the main branch lacks (git cherry: a cherry-picked or squashed commit is not lacking), no subject on a main branch
// names the task (a squash, a hand-written merge), and no branch of the task was pushed (it may have been merged where git here does
// not see it). Throws when git cannot say, and then nothing is judged.
const mergeFacts = (config, id) => {
  const name = config.mainBranch || 'main';
  const main = `refs/heads/${name}`;
  const number = numberIn(id);
  const isMerge = new RegExp(`^Merge (?:(?:remote-tracking )?branch ')?(?:task[-/])?(?:TASK-)?${number}(?![\\d.])(?!.* into (?!(?:main|master)\\b))`, 'i');
  const names = new RegExp(`(?<![a-z0-9])task[-_/ ]?${number}(?![\\d]|\\.\\d)`, 'i');
  const refs = git(config.repo, ['for-each-ref', 'refs/heads', 'refs/remotes', '--format=%(refname)']).split('\n').filter(Boolean);
  const mains = [main, ...refs.filter((ref) => ref.startsWith('refs/remotes/') && ref.endsWith(`/${name}`))];
  const subjects = mains.flatMap((ref) => git(config.repo, ['log', ref, '--format=%s', '-i', '--grep=task', '--max-count=5000']).split('\n'));
  if (subjects.some((subject) => isMerge.test(subject) || carriedTasksOf(subject).includes(id.toUpperCase()))) return { merged: true, unmerged: false };
  const isOwn = new RegExp(`^refs/(?:heads|remotes/[^/]+)/task[-_/](?:TASK-)?${number}(?![\\d.])`, 'i');
  const own = refs.filter((ref) => isOwn.test(ref));
  const lacks = (ref) => git(config.repo, ['cherry', main, ref]).split('\n').some((line) => line.startsWith('+'));
  const unmerged = own.length > 0 && !subjects.some((subject) => names.test(subject)) && own.every((ref) => ref.startsWith('refs/heads/') && lacks(ref));
  return { merged: false, unmerged };
};

// What the record holds about one task. background: the running tasks Claude Code names at the end of the turn.
const factsOf = (config, id, { background = [], tasks = readTasks(path.join(config.backlogDir, 'tasks')), rows = rowsOf(config), checks = checksOf(config) } = {}) => {
  const task = tasks.get(id);
  if (!task) return null;
  const names = new RegExp(`(?<![\\w-])${escapeRegExp(id)}(?!\\w|\\.\\d)`, 'i');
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
    gateQueued: isQueued(check),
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
    return gate && facts.gate === 'running' ? `${status} and its gate is still ${facts.gateQueued ? 'waiting for its turn' : 'running'}` : '';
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

module.exports = { SNAPSHOT_HEAD, snapshotOf, claimsIn, mergeFacts, factsOf, mismatchOf, falseClaims, claimsText };
