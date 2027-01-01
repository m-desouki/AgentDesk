// Local-only coordinator monitor for ONE project (.claude/monitor.json): reads Backlog files + git worktrees. No dependencies.
require('./lib/no-debugger'); // first: this process can hold the Console key
require('./lib/server-errors').stampErrors(); // before the rest: every line this process writes starts with its time
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const crypto = require('crypto');
const { pruneDetails, finishedCards, openCards, restoreDetails } = require('./lib/retention');
const { wireState, acceptsGzip, createGzipCache } = require('./lib/state-wire');
const { roleLineOf } = require('./lib/role-line');
const { GATE_LEDGER, passesOf, phase0Of } = require('./lib/phase0-status');
const { lastResult, isRecent } = require('./lib/last-result');
const vm = require('vm');
const os = require('os');
const { StringDecoder } = require('string_decoder');
const { writeTextAtomic: writeFileAtomic, updateJson } = require('./lib/safe-write');
const { jobHost, isJob } = require('./lib/job-host');
const { OPTION_KINDS } = require('./lib/option-kind');
const { isPostponed } = require('./lib/rejected-card');
const { waitsOf, waitFieldsOf, taskRefOf, taskRefs, saysNone } = require('./lib/waiting-on');
const { startOverlap, behindEach } = require('./lib/start-overlap');
const { watchTree } = require('./lib/watch-tree');
const { repeatTick } = require('./lib/repeat-tick');
const { pidSpace } = require('./lib/file-lock');
const { movesTask, onlyMergedMain, buildsAndReviews, stageRuns, stageFromRuns, saidWaitOf } = require('./lib/task-stage');
const { gateMembers, holdsForMerge, outOfRun, isOutdatedWait } = require('./lib/gate-members');
const { pidAlive } = require('./lib/pid-alive');
const { startOf: startOfPid, sameStart } = require('./lib/platform');
const { MAX_UNVERIFIED_HOLD_MS } = require('./lib/gate-lock');
const { worksOn, tasksOf, alsoTasksOf, namesTask, liveView } = require('./lib/agent-tasks');
const { addRequest, closeRequest, endWrite, archiveClosedRequests } = require('./lib/requests');
const { finishedClicks, mergeTimesOf, clicksByTask, aboutOfDetails } = require('./lib/finished-clicks');
const { isStaleRequest } = require('./lib/open-requests');
const { sendReport } = require('./lib/report-send');
const { settledByOwner, suggestionSettled, askedByDecision, isWithCoordinator, ownerWaiting } = require('./lib/owner-wait');
const { ideaDecisions, inDecisionOf } = require('./lib/idea-decision');
const { spentCheck, deferredIds, closeHandledSteps } = require('./lib/card-visibility');
const { latestNotes, isOfThisDecision, markAnswerRead, readStamps } = require('./lib/note-answers');
const { plainCommand } = require('./lib/plain-command');
const { isSettingType, changeOf, refusalOf, BLOCK_HELD, readWorkSettings, changeWorkSettings, countAgents } = require('./lib/work-settings');
const { isCreditChange } = require('./lib/credit-changes');
const { shownPath } = require('./lib/cli-command');
const { named } = require('./lib/plain-name');
const { isExpectedMs } = require('./lib/expected-time');
const { firstRunOf } = require('./lib/run-legs');
const { drawnTaskIds, remainingTasks, lastRunsOf } = require('./lib/remaining');
const { readyLedger, withReadySince } = require('./lib/ready-told');
const { awaitingReview } = require('./lib/scheduler/credit-fit');
const { creditRows } = require('./lib/credit-rows');
const { isClosedStatus, decisionStatus, decisionFacts, decisionFile, decisionFiles, appliedClicks, isApplied, rememberApplied, rememberReopened, answeredStatus, listedLabels, answerArgs, isRefusedStatus, plainAnswerArgs } = require('./lib/decisions');
const { archiveOldChecks, archiveDoneUserActions, compressOldLogs } = require('./lib/archive-state');
const { timeOf } = require('./lib/backlog-time');
const { loadConfigOrExit, locateConfigFile, readSwitch, mainCheckoutOf } = require('./lib/config');
const config = loadConfigOrExit('monitor server');
const CONFIG_FILE = locateConfigFile().file; // located before the session's id is dropped, as loadConfigOrExit did
delete process.env.CLAUDE_CODE_SESSION_ID; // `serve` run in a session: what this server starts belongs to its own project, wherever that session is bound later
const { createNetProbe, fakeSnapshot } = require('./lib/net-ping');
const i18n = require('./lib/i18n-safe');
const loadLevel = require('./lib/load-level');
const gateLive = require('./lib/gate-live');
const gateResult = require('./lib/gate-result');
const { liveGateHoldersAsync } = require('./lib/gate-lock');
const { parsePs, classify } = require('./lib/janitor-rules');
const { allProcessesAsync, LOOK_EVERY_MS, stopRefusal } = require('./lib/platform');
const { isWindows, writePrivate } = require('./lib/platform/files');
const { archiveAgents, archivedCounts, archivedRows, recentlyArchived } = require('./lib/archive-agents');
const { readGateTally, startGateTally } = require('./lib/gate-tally');
const { projectTotals } = require('./lib/project-totals');
const { closeEndedAgents, endReasonOf } = require('./lib/ended-agents');
const { sweepJobs, resultGoesTo } = require('./lib/background-jobs');
const { createJanitorRuns } = require('./lib/janitor-runs');
const { readWaits, pruneWaits, waitDir } = require('./lib/permission-wait');
const { refreshActivity, beatOf, withBeat, closedByMonitor, lastActivityMs } = require('./lib/agent-activity');
const { noteAway } = require('./lib/agent-away');
const { pruneBeats } = require('./lib/agent-beat');
const { pruneAsked } = require('./lib/asked-question');
const { stallOf, announceStalls, isPresumedGone, isUnconfirmed } = require('./lib/agent-stall');
const PROCESS_STARTED_MS = Date.now() - process.uptime() * 1000;
const isGoneAgent = (agent, now, agents) => isUnconfirmed(agent, PROCESS_STARTED_MS) || isPresumedGone(agent, now, agents);
const { closeDue, planLimitFacts, FILE: PLAN_LIMIT_FILE } = require('./lib/plan-limit');
const { postFeedEntry } = require('./lib/archive-feed');
const { indexOf: usageIndexOf, INDEX_NAME: USAGE_FILE, startUsage, summarizeUsage, readPrices } = require('./lib/usage');
const { tooOldForTokens } = require('./lib/claude-code');
const { resolvePrices } = require('./lib/prices');
const { stageTimes } = require('./lib/stage-times');
const { taskLog } = require('./lib/task-log');
const { todaySummary, startOfLocalDay, deployRecords, decisionClosedAt } = require('./lib/today');
const { createScheduler } = require('./lib/scheduler/service');
const { createSettleTries } = require('./lib/settle-tries');
const { lockFreed } = require('./lib/file-lock');
const { removeOldFiles } = require('./lib/scheduler/old-files');
const { mergedButOpen } = require('./lib/forgotten-status');
const { parseFrontmatter } = require('./lib/frontmatter');
const { isReadableFile, isInFolder, readFolderFile, readHead, plainText } = require('./lib/project-file');
const { programPath, backlogCommand } = require('./lib/program-path');
const { STOP_PATH, refusalOf: stopRequestRefusal } = require('./lib/stop-request');
const { openInViewer, isOpenable, shownPictures, listedPicture, pictureType, PICTURE_MAX_BYTES } = require('./lib/card-pictures');
const { isRefused, maxBytesOf, openStateFile, readStateJson, readStateJsonOr, readStateText, readStateTextOr, sayRefused } = require('./lib/state-file');
const { taskRefsOf, mergedBranchOf, taskBranchOf, taskMergeOf, claimMerges } = require('./lib/task-refs');
const { isPutOnTip, undoneBy } = require('./lib/merge-proof');
const { createShipped } = require('./lib/shipped');
const { createRevertLookup } = require('./lib/revert-lookup');
const { issuedCopy, loadIssued, pruneIssued, saveLedger } = require('./lib/issued-ledger');
const { createClientClicks } = require('./lib/client-clicks');
const { createCredit } = require('./lib/credit-client');
const reader = require('./lib/reader-mode');
const { removeLeftovers } = require('./lib/credit-leftovers');
const { readOwnProblems, aboutThisInstall } = require('./lib/problem-report');
const { newerPluginVersion } = require('./lib/server-version');
const { diagnosticsText } = require('./lib/diagnostics');
const { isTakeoverPending } = require('./lib/takeover');
const { finishedSince, SEEN_FILE } = require('./lib/finished-since');
const { coordinatorNow, dirOf: coordinatorDir } = require('./lib/coordinator-now');
const { undeliveredByTask, sourcesOf: resultSourcesOf } = require('./lib/result-delivery');
const { ownCheckouts, gitTrouble, otherBacklog, gitFolderOf } = require('./lib/checkouts');
const { isCreditFolder, safeArgs } = require('./lib/credit-folder');
const { settleTask } = require('./lib/task-copies');
const { LEDGER: TASK_STATUS_LEDGER, statusNotesOf } = require('./lib/task-status-events');
const { blobIdOf, taskIdOfFile, createTaskBases } = require('./lib/task-bases');
const { keyOf, sameTask, taskIn } = require('./lib/task-id');
const { FILE: TASK_WAITS_FILE, waitsIn, splitWaits, forgetEnded } = require('./lib/task-waits');
// The node binary for child scripts: process.execPath disappears when Homebrew upgrades Node under a long-running process.
const nodeBinary = () => (require('fs').existsSync(process.execPath) ? process.execPath : 'node');

const PROJECT = config.repo;
const MAIN_BRANCH = config.mainBranch;
const BACKLOG_DIR = config.backlogDir;
const BACKLOG_RELATIVE = path.relative(config.repo, config.backlogDir); // the same folder inside every worktree
const PORT = config.port;
const ACTIVE_WINDOW_MS = 2 * 60 * 1000;
const ABOUT = aboutThisInstall(); // read once: the version this server started with
// MONITOR_STATE_DIR / MONITOR_REPLAY are for a replay instance on a test port only (never set for the real monitor).
const STATE_DIR = process.env.MONITOR_STATE_DIR ? path.resolve(process.env.MONITOR_STATE_DIR) : config.stateDir;
const REPLAY = (() => { try { return process.env.MONITOR_REPLAY ? JSON.parse(process.env.MONITOR_REPLAY) : null; } catch { return null; } })();
// Finished agents stay in the panel (collapsed into the finished group after 30 min) for a few hours, then move to the archive.
const ARCHIVE_AFTER_MS = 3 * 60 * 60 * 1000;
// A recorded agent still "working" whose trail (or, without one, its row) has been quiet too long is shown as silent
// (probably gone), not active: lib/agent-activity.js.
// Pending/picked requests are always shown; closed ones only the most recent few.
const CLOSED_REQUESTS_SHOWN = 30;
const REQUESTS_FILE = path.join(STATE_DIR, 'requests.jsonl');
const USER_ACTIONS_FILE = path.join(STATE_DIR, 'user-actions.json');
// The largest click body: a COMMENT_MAX note of 4-byte characters (each one 2 UTF-16 units and 4 UTF-8 bytes), or the same note
// sent with every character \u-escaped (6 bytes per unit), plus a 1000-unit step answer the same way and the other fields.
// 8192 bytes refused a long Arabic note with an emoji or two as "body too large".
const MAX_BODY = 32 * 1024;
// Every URL the monitor prints is http://127.0.0.1:<port>; the localhost name is still accepted for a page opened that way.
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
// Requests must name this server as their Host: a page on another site cannot reach the monitor through DNS rebinding.
// (The server binds 127.0.0.1 only, so there is no IPv6 name to allow.)
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
// A new random token at every server start. It is never put in an answer a script can read: the page gets it as an HttpOnly,
// SameSite=Strict cookie set with the page itself (GET or HEAD /), and the browser sends it back with each click. Local tools
// running as the owner read it from TOKEN_FILE (mode 0600, rewritten at each start) and send it as X-Monitor-Token.
// It stops a request that never read from this server first: a blind curl, a replayed old request, a page on another origin.
// It does NOT stop a local process that loads the page first and keeps the cookie; see README "Limits".
const ACTION_TOKEN = crypto.randomBytes(16).toString('hex');
const TOKEN_FILE = path.join(STATE_DIR, 'action-token');
const TOKEN_COOKIE = `agentdesk_token_${PORT}`; // a cookie is per host, not per port: two monitors on one machine keep their own
const TOKEN_COOKIE_HEADER = `${TOKEN_COOKIE}=${ACTION_TOKEN}; Path=/; HttpOnly; SameSite=Strict`;
// For work on Console credit alone (lib/credit-service.js): given out with the page like the token, and written to no file.
const PAGE_SECRET = crypto.randomBytes(16).toString('hex');
const PAGE_COOKIE = `agentdesk_page_${PORT}`;
const PAGE_COOKIES = [TOKEN_COOKIE_HEADER, `${PAGE_COOKIE}=${PAGE_SECRET}; Path=/; HttpOnly; SameSite=Strict`];
// created 0600 and chmod-ed again (a file left by an older server may be wider); a replay instance shares the live state folder
// and must not replace the live server's token
let tokenIsPrivate = true; // false on Windows, where it must be proven that nobody else can read the file: then no click is taken
const writeTokenFile = () => {
  if (REPLAY || reader.isReader) return;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    if (isWindows) { tokenIsPrivate = false; writePrivate(TOKEN_FILE, `${ACTION_TOKEN}\n`); tokenIsPrivate = true; return; }
    const temp = `${TOKEN_FILE}.${process.pid}.tmp`;
    fs.rmSync(temp, { force: true });
    fs.writeFileSync(temp, `${ACTION_TOKEN}\n`, { mode: 0o600, flag: 'wx' });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, TOKEN_FILE);
    fs.chmodSync(TOKEN_FILE, 0o600);
  } catch (e) { console.error('could not write the action token file', e && e.message); }
};
writeTokenFile();
const isSecret = (sent, secret) => { const given = Buffer.from(String(sent || '')); const real = Buffer.from(secret); return given.length === real.length && crypto.timingSafeEqual(given, real); };
const sameToken = (sent) => isSecret(sent, ACTION_TOKEN);
const cookieOf = (req, name) => {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return '';
};
const cookieToken = (req) => cookieOf(req, TOKEN_COOKIE);
const tokenMatches = (req) => tokenIsPrivate && (sameToken(cookieToken(req)) || sameToken(req.headers['x-monitor-token']));
const DRAFTS_DIR = path.join(BACKLOG_DIR, 'drafts');
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

// A state file the server reads (agents, checks, user actions, deploy, details, gate runs). A missing file is {} as before. One that does
// not parse, or cannot be read (EACCES...), is never shown as empty (an empty agents.json once hid every working agent): the last value
// this server read from it is used; only when there is none (right after a start) its last good copy, <file>.prev (kept by
// lib/safe-write.js), which can be older than what this server already saw; else {}. Each such file is listed in state.stateWarnings,
// which the page shows as an alert, until the file reads and parses again.
const lastGoodJson = new Map(); // file -> the last value that parsed
const brokenJson = new Map(); // file -> { name, from: 'memory' | 'prev' | 'none' }
const fallbackJson = (file, why) => {
  let value, from = 'none';
  if (lastGoodJson.has(file)) { value = structuredClone(lastGoodJson.get(file)); from = 'memory'; }
  else {
    try { value = readStateJson(`${file}.prev`); from = 'prev'; } catch { value = {}; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { value = {}; from = 'none'; } // (0.2.42) same rule as readJson
  }
  if (brokenJson.get(file)?.from !== from) console.error(`${new Date().toISOString()} state file ${file} ${why}; using ${from === 'prev' ? 'its .prev copy' : from === 'memory' ? 'the last value read' : 'an empty value'}`);
  brokenJson.set(file, { name: path.basename(file), from });
  return value;
};
const readJson = (file) => {
  let text;
  try { text = readStateText(file); } catch (e) {
    if (e.code === 'ENOENT') { brokenJson.delete(file); lastGoodJson.delete(file); return {}; }
    return fallbackJson(file, `cannot be read (${e.code || e.message})`);
  }
  let value;
  try { value = JSON.parse(text); } catch { return fallbackJson(file, 'does not parse'); }
  // (0.2.42) Every file read here is an object keyed by id. Valid JSON that is not one (null, a string, a list) made each build
  // throw on it, so /api/state answered 503 until the file changed; it is treated like a file that does not parse.
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallbackJson(file, 'is not a JSON object');
  lastGoodJson.set(file, structuredClone(value));
  brokenJson.delete(file);
  return value;
};
// What keeps tasks, decisions or branches off the page although they may be on disk. The page must say it, never look calmly empty:
// a backlog folder or file that cannot be read, a backlog that is somewhere else, a git that gives no answer.
const unreadBacklog = new Map(); // folder -> { name, files, file? }: files 0 when the folder itself cannot be read; file: the first one's name
let gitWarning = null;
const stateWarnings = () => [
  ...[...brokenJson.values()].map((w) => ({ kind: 'stateFile', ...w })),
  ...[...unreadBacklog.values()].map((w) => ({ kind: 'backlogRead', ...w })),
  ...(gitWarning ? [gitWarning] : []),
];

// A user action is a question (needs a typed answer) when its title ends with a question mark or kind is "question".
const isQuestionItem = (a) => a.kind === 'question' || i18n.match.questionEnd.test(String(a.title || ''));

// The words the owner has to type in the chat (card.js keeps them to one line). Such a card has no reply box and no hand-over: neither is the owner's yes.
const phraseOf = (a) => (typeof a.phrase === 'string' ? plainCommand(a.phrase).replace(/\n/g, ' ') : '');

// Manual steps the coordinator asks the user to do; keyed by id.

// Machine load for the header: 1/5/15-minute load average, core count and running gates (verify.js processes).
// Heavy local work besides gates, for the "where" chip: the janitor's own classification of the process list.
// Gates are left out (gateIds already has them); light helpers (fixture server, Meilisearch, next start) are not "heavy".
const HEAVY_LOCAL_KINDS = new Set(['node-test', 'next-dev', 'next-build', 'chrome', 'emulator']);
const IOS_SIMULATOR_PROCESS = /(?:^|\/)launchd_sim(?:\s|$)/;
const CHROME_CHILD_PROCESS = /\s--type=/; // renderer / gpu / utility helpers of a browser already counted
const countHeavyLocalWork = (psText) => {
  const countByKind = {};
  for (const proc of parsePs(psText)) {
    const kind = IOS_SIMULATOR_PROCESS.test(proc.command) ? 'simulator' : classify(proc);
    if (kind !== 'simulator' && !HEAVY_LOCAL_KINDS.has(kind)) continue;
    if (kind === 'chrome' && CHROME_CHILD_PROCESS.test(proc.command)) continue;
    countByKind[kind] = (countByKind[kind] || 0) + 1;
  }
  return countByKind;
};
// null: the process list cannot be read (`ps` is refused, cannot be started or does not answer). The page says unknown, not "nothing".
const readHeavyLocalWork = () => new Promise((resolve) => {
  allProcessesAsync((err, out) => {
    try { resolve(err || !out ? null : countHeavyLocalWork(String(out))); } catch { resolve(null); }
  });
});
// This project's running gates: the live holders of the gate id locks in this project's state directory. (The process list is
// machine-wide: another project's `verify.js MAIN` must never show up here.)
const GATE_LOCKS_DIR = path.join(config.stateDir, 'locks');
const readRunningGateIds = async () => {
  const gates = new Set();
  try { for (const holder of await liveGateHoldersAsync(GATE_LOCKS_DIR)) if (/^(TASK-\d+(?:\.\d+)*|MAIN)$/.test(holder.id)) gates.add(holder.id); }
  catch (e) { console.error('could not read the gate locks', e && e.message); }
  if (REPLAY && Array.isArray(REPLAY.gates)) REPLAY.gates.forEach((g) => gates.add(String(g)));
  return [...gates];
};
// The load level (lib/load-level.js) and the automatic intervention in danger (lib/load-guard.js) ride on this 5-second reading:
// machine.level, machine.limits and machine.guard are the one definition the page, next.room and the gate read.
let loadGuard = null;
const loadGuardOf = () => {
  if (loadGuard !== null) return loadGuard;
  const enabled = !process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY && !reader.isReader && process.env.AGENTDESK_LOAD_GUARD !== 'off';
  if (!enabled) return (loadGuard = false);
  const { createGuard, systemDeps } = require('./lib/load-guard');
  const feed = (kind, text) => {
    try { require('./lib/safe-write').appendFeedLine(path.join(STATE_DIR, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind, ref: '', text, auto: true, ...(kind === 'info' ? { routine: true } : {}) }); }
    catch (e) { console.error('load guard: feed line not written', e && e.message); }
  };
  loadGuard = createGuard({ stateDir: STATE_DIR, deps: systemDeps({ stateDir: STATE_DIR, root: config.root, language: config.language, translate: i18n.translate, feed }) });
  process.on('exit', () => { try { loadGuard.release(); } catch { /* best effort: the next server resumes them */ } });
  // a gate killed while its load card was open leaves the card: closed as superseded once its process is gone (lib/load-card.js)
  setInterval(() => {
    try { require('./lib/load-card').sweepOrphans({ stateDir: STATE_DIR, alive: require('./lib/load-card').gateRuns, supersede: (card) => { runBacklog(['decision', 'edit', card, '-s', 'superseded']); }, proven: (card, task, start) => require('./lib/load-card').isLoadCard({ backlogDir: BACKLOG_DIR, stateDir: STATE_DIR, card, task, gateStart: start, translate: i18n.translate, language: config.language }), feed, translate: i18n.translate, language: config.language }); }
    catch (e) { console.error('load cards: sweep failed', e && e.message); }
  }, 60 * 1000).unref();
  return loadGuard;
};
const readMachineLoad = async () => {
  const [one, five, fifteen] = os.loadavg();
  const cores = loadLevel.coreCount();
  const tenths = (load) => (process.platform === 'win32' ? null : Math.round(load * 10) / 10); // Windows keeps no load average: node says 0 there, which is not known
  const base = { platform: process.platform, one: tenths(one), five: tenths(five), fifteen: tenths(fifteen), cores };
  const [gateIds, heavyLocalWork] = await Promise.all([readRunningGateIds(), readHeavyLocalWork()]);
  const loadStart = config.scheduler?.loadStart || null;
  let view = null;
  const guard = loadGuardOf();
  if (guard) { try { view = guard.tick({ one, cores, loadStart }); } catch (e) { console.error('load guard failed', e && e.message); } }
  if (!view) { const limits = loadLevel.limitsOf({ cores, loadStart }); view = { level: loadLevel.levelOf(one, limits), limits, guard: { active: false, step: 0, since: '' } }; }
  // gateIds: every live gate; gateWaitIds: those of them that only wait for their turn
  const gateWaitIds = gateIds.length ? gateResult.waitingGates(gateIds, readJson(path.join(STATE_DIR, 'checks.json'))) : [];
  return { ...base, level: view.level, limits: { high: view.limits.high, danger: view.limits.danger }, guard: view.guard, gates: gateIds.length, gateIds, gateWaitIds, heavyLocalWork };
};

const readUserActions = () => Object.values(readJson(USER_ACTIONS_FILE))
  .filter((a) => a && typeof a === 'object' && typeof a.id === 'string')
  .map((a) => ({ id: a.id, title: String(a.title || ''), detail: String(a.detail || ''), command: plainCommand(a.command), ...(phraseOf(a) ? { phrase: phraseOf(a) } : {}), risk: a.risk ? String(a.risk) : '', isQuestion: !phraseOf(a) && isQuestionItem(a), delegatable: a.delegatable !== false, status: a.status === 'done' ? 'done' : a.status === 'skipped' ? 'skipped' : 'open', createdAt: String(a.createdAt || ''), ...(/^TASK-\d{1,6}(?:\.\d+)*$/i.test(a.task || '') ? { task: String(a.task).toUpperCase() } : {}) }));

// News feed: feed.jsonl is append-only (written by monitor/feed.js). The state carries the newest FEED_LIMIT entries
// (newest first); older ones are served on demand by /api/feed (the Older button).
const FEED_FILE = path.join(STATE_DIR, 'feed.jsonl');
const FEED_LIMIT = 80;
const FEED_OLDER_MAX = 300;
let feedTotal = 0;
const FEED_KINDS = new Set(['info', 'done', 'warn', 'need']);
// Append-only JSONL files (feed, requests) are read incrementally: only the bytes added since the last read are parsed.
// A file that was replaced, truncated or rewritten (new inode, smaller, or different bytes just before the old end)
// is read again from the start. shape(obj) returns the row to keep, or null to drop the line.
const jsonlCache = new Map();
const JSONL_ANCHOR = 64;
const readAt = (fd, pos, len) => { const buf = Buffer.alloc(len); return buf.subarray(0, len ? fs.readSync(fd, buf, 0, len, pos) : 0); };
const readJsonl = (file, shape) => {
  let fd, st;
  try { ({ fd, stat: st } = openStateFile(file, { maxBytes: maxBytesOf(file) })); } catch (e) {
    if (e.code === 'ENOENT') { jsonlCache.delete(file); brokenJson.delete(file); return []; }
    // refused (lib/state-file.js) or not opened (EACCES, EMFILE...): the lines read before are kept, and the page says that the file
    // cannot be read. An empty list here reopened answered cards and emptied the feed.
    const kept = jsonlCache.get(file);
    if (isRefused(e)) sayRefused(e);
    else if (!brokenJson.has(file)) console.error(`${new Date().toISOString()} state file ${file} cannot be read (${e.code || e.message})`);
    brokenJson.set(file, { name: path.basename(file), from: kept ? 'memory' : 'none' });
    return kept ? kept.rows : [];
  }
  brokenJson.delete(file);
  try {
    let c = jsonlCache.get(file);
    if (c && (c.ino !== st.ino || st.size < c.size || !readAt(fd, c.size - c.anchor.length, c.anchor.length).equals(c.anchor))) c = null;
    if (!c) c = { ino: st.ino, size: 0, anchor: Buffer.alloc(0), carry: '', dec: new StringDecoder('utf8'), rows: [] };
    if (st.size > c.size) {
      const chunk = readAt(fd, c.size, st.size - c.size);
      const lines = (c.carry + c.dec.write(chunk)).split('\n');
      c.carry = lines.pop(); // a half-written last line waits for the next read
      let added = 0;
      for (const line of lines) {
        if (!line.trim()) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        const row = shape(o);
        if (row) { c.rows.push(row); added++; }
      }
      if (added) c.rows = c.rows.slice(); // a new array per change, so callers can memoize on identity
      c.size += chunk.length;
      c.anchor = readAt(fd, Math.max(0, c.size - JSONL_ANCHOR), Math.min(JSONL_ANCHOR, c.size));
    }
    jsonlCache.set(file, c);
    return c.rows;
  } catch { return (jsonlCache.get(file) || { rows: [] }).rows; }
  finally { try { fs.closeSync(fd); } catch {} }
};

const shapeFeed = (e) => (!e || typeof e !== 'object' || typeof e.text !== 'string' ? null
  : { id: String(e.id || ''), at: String(e.at || ''), kind: FEED_KINDS.has(e.kind) ? e.kind : 'info', ref: e.ref ? String(e.ref) : '', text: e.text.slice(0, 300),
    ...(e.routine === true ? { routine: true } : {}) }); // a routine line its writer marked: the page may fold it
const readFeed = (skip = 0, limit = FEED_LIMIT) => {
  const rows = readJsonl(FEED_FILE, shapeFeed);
  feedTotal = rows.length;
  const out = [];
  for (let i = rows.length - 1 - skip; i >= 0 && out.length < limit; i--) out.push(rows[i]);
  return out;
};
// (0.2.42) Older entries by cursor: the entry the page holds last (its time and id), not a count. A count taken
// when the button is pressed points elsewhere once new entries arrive, and the entries between are never shown.
// A cursor entry that is no longer in the file (archived) falls back to its time.
const readFeedBefore = (before, id, limit) => {
  const rows = readJsonl(FEED_FILE, shapeFeed);
  feedTotal = rows.length;
  let from = -1, found = false;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].id === id && rows[i].at === before) { from = i - 1; found = true; break; }
  if (!found) for (let i = rows.length - 1; i >= 0; i--) if (rows[i].at < before) { from = i; break; }
  const out = [];
  for (let i = from; i >= 0 && out.length < limit; i--) out.push(rows[i]);
  return out;
};

// Async git with a small concurrency limit, so a state build never blocks the event loop or floods the machine.
const GIT_CONCURRENCY = 4;
const GIT_TIMEOUT_MS = 20000;
let gitRunning = 0;
const gitQueue = [];
const gitPump = () => {
  while (gitRunning < GIT_CONCURRENCY && gitQueue.length) {
    const job = gitQueue.shift();
    gitRunning++;
    const child = execFile(programPath('git'), job.args, { cwd: job.cwd, windowsHide: true, encoding: job.raw ? 'buffer' : 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, ...(job.env ? { env: { ...process.env, ...job.env } } : {}) }, (err, stdout, stderr) => {
      gitRunning--;
      job.resolve(err ? { ok: false, out: '', code: err.code, stderr: String(stderr || '') } : { ok: true, out: job.raw ? stdout : String(stdout).trim() });
      gitPump();
    });
    if (job.input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(job.input); }
  }
};
// env: added to the environment; input: written to git's stdin; raw: the output as bytes, not trimmed
const gitRun = (cwd, args, { env, input, raw } = {}) => new Promise((resolve) => { gitQueue.push({ cwd, args, env, input, raw, resolve }); gitPump(); });
const git = async (cwd, args) => (await gitRun(cwd, args)).out;
const gitOk = async (cwd, args) => (await gitRun(cwd, args)).ok;
// In a worktree. In that of a run on Console credit git starts nothing that the run's files choose, or is not asked (lib/credit-folder.js).
let commonDir = '';
const gitRunIn = async (dir, args) => {
  if (isCreditFolder(dir) && !commonDir) {
    const found = await gitRun(PROJECT, ['rev-parse', '--git-common-dir']);
    if (found.ok) commonDir = path.resolve(PROJECT, found.out);
  }
  const safe = safeArgs(dir, commonDir, args);
  return safe ? gitRun(dir, safe) : { ok: false, out: '' };
};
// null: such a folder gave no answer, so nothing is known of it
const gitIn = async (dir, args) => { const { ok, out } = await gitRunIn(dir, args); return !ok && isCreditFolder(dir) ? null : out; };

// Run fn over items with at most `limit` in flight; one failing item never breaks the rest (its result is `fallback`).
const mapLimit = async (items, limit, fn, fallback = null) => {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; try { out[i] = await fn(items[i], i); } catch { out[i] = fallback; } } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};

// Markdown rows are cached per file: a state build stats the files and re-reads only the changed ones. A file counts as
// changed when its mtime, size, change time or inode differs: a status edit can keep the size ("proposed" and "accepted"
// are the same length), and the mtime alone is not always enough (a coarse clock, a restored timestamp).
// 170 worktrees x 390 task files used to be read and parsed on every build (about 50MB, with the event loop blocked).
// maxAgeMs > 0: a directory scanned less than that long ago is not even stat-ed again (old worktrees' copies).
// Rows are shared between builds: callers must copy, never mutate.
const mdDirCache = new Map(); // dir -> { at, files: Map(name -> { mtimeMs, ctimeMs, ino, size, row }), rows }
// Most worktree copies of a task file are byte-identical: one parsed row per distinct content (by hash), shared by
// every copy. The JSON round trip detaches the row's strings from the file text, so the text can be freed.
const rowsByHash = new Map();
// What the merge of a task's copies needs of a row and the page does not (lib/task-copies.js): the git id of the file it was read from,
// and its criteria one by one.
const rowDetails = new WeakMap(); // row -> { blob, items: [{ text, done }] }
let internedSinceSweep = 0;
const countItems = (items) => ({ acDone: items.filter((item) => item.done).length, acTotal: items.length });
// On Windows git usually checks a file out with \r\n and keeps it with \n: its id there is the id of the second.
const asCommitted = (written) => (process.platform === 'win32' ? plainText(written) : written);
const internRow = (written) => {
  const key = crypto.createHash('sha1').update(written).digest('base64');
  let row = rowsByHash.get(key);
  if (!row) {
    const text = plainText(written);
    const meta = parseFrontmatter(text);
    const items = [...text.matchAll(/^- \[([x ])\] #\d*[ \t]*(.*)$/gm)].map(([, mark, words]) => ({ text: words.trim(), done: mark === 'x' }));
    const { refBranch, refCommit } = taskRefsOf(text, meta);
    row = JSON.parse(JSON.stringify({ ...meta, ...countItems(items), ...(refBranch ? { refBranch } : {}), ...(refCommit ? { refCommit } : {}) }));
    rowsByHash.set(key, row);
    rowDetails.set(row, { blob: blobIdOf(asCommitted(written)), items: JSON.parse(JSON.stringify(items)) });
    // Now and then, forget the rows no cached file uses any more (older versions of edited files).
    if (++internedSinceSweep >= 2000) {
      internedSinceSweep = 0;
      const used = new Set();
      for (const d of mdDirCache.values()) for (const e of d.files.values()) used.add(e.row);
      for (const [k, r] of rowsByHash) if (!used.has(r)) rowsByHash.delete(k);
    }
  }
  return row;
};
const isGone = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR';
const ITEM_FILE = /^(?:task|draft|decision)-\d/i; // Backlog.md's own names: one of these without an id in it is a damaged file
const shownFolder = (dir) => { const inside = path.relative(config.root, dir); return inside.startsWith('..') ? dir : inside; };
const readMarkdownDir = async (dir, maxAgeMs = 0) => {
  const hit = mdDirCache.get(dir);
  if (hit && maxAgeMs && isRecent(hit.at, maxAgeMs)) return hit.rows;
  let names;
  try { names = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.md')); }
  catch (e) {
    if (isGone(e)) { unreadBacklog.delete(dir); mdDirCache.delete(dir); return []; }
    unreadBacklog.set(dir, { name: shownFolder(dir), files: 0 });
    return hit ? hit.rows : [];
  }
  let root;
  try { root = await fs.promises.realpath(dir); } catch { return hit ? hit.rows : []; } // gone since: the next build sees it
  const old = hit ? hit.files : new Map();
  const files = new Map();
  const unread = [];
  // A worktree can be removed mid-scan; skip files that vanished instead of crashing the monitor.
  await mapLimit(names, 16, async (f) => {
    const full = path.join(dir, f);
    let st;
    try { st = await fs.promises.stat(full); } catch (error) { if (!isGone(error)) unread.push(f); return; }
    let e = old.get(f);
    if (!e || e.mtimeMs !== st.mtimeMs || e.size !== st.size || e.ctimeMs !== st.ctimeMs || e.ino !== st.ino) {
      let text;
      if (!isReadableFile(st)) { unread.push(f); return; }
      try {
        if (!isInFolder(root, await fs.promises.realpath(full))) { unread.push(f); return; }
        text = await fs.promises.readFile(full, 'utf8');
      } catch (error) { if (!isGone(error)) unread.push(f); return; }
      e = { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, size: st.size, row: internRow(text) };
    }
    if (!e.row.id && ITEM_FILE.test(f)) unread.push(f);
    files.set(f, e);
  });
  if (unread.length) unreadBacklog.set(dir, { name: shownFolder(dir), files: unread.length, file: unread.sort()[0] }); else unreadBacklog.delete(dir);
  const rows = names.map((f) => files.get(f)).filter(Boolean).map((e) => e.row);
  mdDirCache.set(dir, { at: Date.now(), files, rows });
  return rows;
};
// Old worktrees' task copies are re-checked every 15-30s (spread out, so they never all fall due in one build).
const OTHER_TASKS_TTL_MS = Number(process.env.MONITOR_COPIES_TTL_MS) || 15000; // the variable: tests
const spreadOf = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % OTHER_TASKS_TTL_MS; };
const copiesAgeOf = (wt) => OTHER_TASKS_TTL_MS + spreadOf(wt.path);
// Nothing watches a worktree's backlog folder, and a build only re-reads the ones that are due: a change made there alone waited for the
// next build after that, up to 45 s. This looks at the due ones between builds, and builds when one of them changed.
const COPIES_SWEEP_MS = Math.min(5000, OTHER_TASKS_TTL_MS);
let linkedCheckouts = []; // of the last build
const sweepCopies = async () => {
  try {
    const changed = await mapLimit(linkedCheckouts, 4, async (wt) => {
      const before = mdDirCache.get(tasksDirOf(wt))?.rows || [];
      const after = await readMarkdownDir(tasksDirOf(wt), copiesAgeOf(wt));
      return after.length !== before.length || after.some((row, i) => row !== before[i]);
    }, false);
    if (changed.includes(true)) kick();
  } catch (e) { console.error('worktree copies failed', e && e.message); }
  setTimeout(sweepCopies, COPIES_SWEEP_MS).unref?.();
};

const descriptionOf = (text) => between(stripFrontmatter(text), '<!-- SECTION:DESCRIPTION:BEGIN -->', '<!-- SECTION:DESCRIPTION:END -->') || '';

// Suggestions are the project's Backlog drafts, whatever their labels: high → medium → low priority, newest first within a priority.
// One spelling for the ids the page sends back: DRAFT-7 and decision-7, however the file writes them (a hand edit, another tool).
const draftIdOf = (id) => (/^draft-\d+$/i.test(String(id)) ? String(id).toUpperCase() : String(id));
const decisionIdOf = (id) => (/^decision-\d+$/i.test(String(id)) ? String(id).toLowerCase() : String(id));
const readSuggestions = () => {
  let names = [];
  try { names = fs.readdirSync(DRAFTS_DIR).filter((f) => f.endsWith('.md')); }
  catch (e) {
    if (isGone(e)) unreadBacklog.delete(DRAFTS_DIR); else unreadBacklog.set(DRAFTS_DIR, { name: shownFolder(DRAFTS_DIR), files: 0 });
    return [];
  }
  const out = [];
  const unread = [];
  for (const name of names) {
    let text;
    try { text = readFolderFile(DRAFTS_DIR, name); } catch (e) { if (!isGone(e)) unread.push(name); continue; }
    if (text === null) { unread.push(name); continue; }
    const meta = parseFrontmatter(text);
    if (!meta.id) continue;
    const description = descriptionOf(text);
    const firstLine = (description.split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/^[>*\-\s]+/, '').trim()).find(Boolean) || '');
    out.push({
      id: draftIdOf(meta.id),
      title: String(meta.title || ''),
      priority: String(meta.priority || '').toLowerCase(),
      labels: meta.labels || [],
      deferred: (meta.labels || []).includes(LATER),
      created_date: String(meta.created_date || ''),
      updated_date: String(meta.updated_date || meta.created_date || ''),
      summary: firstLine.length > 160 ? `${firstLine.slice(0, 159)}…` : firstLine,
    });
  }
  if (unread.length) unreadBacklog.set(DRAFTS_DIR, { name: shownFolder(DRAFTS_DIR), files: unread.length, file: unread.sort()[0] }); else unreadBacklog.delete(DRAFTS_DIR);
  const rank = (s) => PRIORITY_RANK[s.priority] ?? 3;
  return out.sort((a, b) => rank(a) - rank(b) || b.created_date.localeCompare(a.created_date));
};

// A suggestion whose work already started leaves the list by itself: a live task with the same title, created at or after
// the draft (the idea was copied into a task and the draft was never archived). An older task with that title is other work,
// and a cancelled (archived) task brings the suggestion back.
const titleKey = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const notYetStarted = (suggestions, tasks) => suggestions.filter((suggestion) => {
  const title = titleKey(suggestion.title);
  const draftedAt = timeOf(suggestion.created_date);
  return !title || !tasks.some((task) => {
    if (titleKey(task.title) !== title) return false;
    const taskAt = timeOf(task.created_date);
    return Number.isNaN(draftedAt) || Number.isNaN(taskAt) || taskAt >= draftedAt;
  });
});

// The main checkout and the worktrees directly in worktreesDir, as the janitor sees them (janitor.js worktreeInventory). The
// project's own folder is always there, whatever git says about it (lib/checkouts.js). When git gives no answer for a moment, its last answer still counts.
let lastListing = '';
const listWorktrees = async () => {
  const listed = await gitRun(PROJECT, ['worktree', 'list', '--porcelain'], { env: { LC_ALL: 'C' } }); // LC_ALL: the reason is read from git's own words
  const trouble = gitTrouble(listed);
  lastListing = trouble ? lastListing : listed.out;
  gitWarning = trouble ? { kind: 'git', name: trouble } : null;
  return ownCheckouts(lastListing, config);
};
const tasksDirOf = (checkout) => (checkout.main ? path.join(BACKLOG_DIR, 'tasks') : path.join(checkout.path, checkout.inside, BACKLOG_RELATIVE, 'tasks'));

const latestMtime = async (dir, depth = 0) => {
  let newest = 0;
  let entries = [];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  const results = await mapLimit(entries.filter((e) => !['node_modules', '.git', '.next'].includes(e.name)), 8, async (e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return depth < 4 ? latestMtime(full, depth + 1) : 0;
    try { return (await fs.promises.stat(full)).mtimeMs; } catch { return 0; }
  }, 0);
  for (const r of results) newest = Math.max(newest, r || 0);
  return newest;
};

// Worktree activity (changed files + last edit), kept by a background sweep instead of walking every worktree on
// every state build (170 worktrees x ~1900 stats + 170 `git status`). A worktree edited in the last hour is
// re-checked every 15s, a dormant one every 2 minutes; a sweep handles at most WT_SWEEP_MAX worktrees.
// `--no-optional-locks`: this background status never takes index.lock, so it cannot break an agent's git command.
// Last edit = newest of: the changed/untracked files git reports, and the worktree's own index / HEAD / reflog.
const WT_HOT_TTL_MS = 15000;
const WT_COLD_TTL_MS = 2 * 60 * 1000;
const WT_HOT_WINDOW_MS = 60 * 60 * 1000;
const WT_SWEEP_MS = 5000;
const WT_SWEEP_MAX = 24;
const WT_STAT_MAX = 200;
const wtInfoCache = new Map(); // worktree path -> { at, mtime, changed }
const wtGitDirs = new Map();
let wtTracked = [];
let wtSweeping = false;
const worktreeGitDir = async (wtPath) => {
  if (wtGitDirs.has(wtPath)) return wtGitDirs.get(wtPath);
  let dir = '';
  try {
    const dotGit = path.join(wtPath, '.git');
    const kind = await fs.promises.stat(dotGit);
    if (kind.isDirectory()) dir = dotGit;
    else if (kind.isFile()) dir = path.resolve(wtPath, (readHead(dotGit).match(/^gitdir:\s*(.+)$/m) || [])[1] || '');
  } catch { return ''; }
  if (wtGitDirs.size > 1000) wtGitDirs.clear();
  wtGitDirs.set(wtPath, dir);
  return dir;
};
const scanWorktree = async (w) => {
  const res = await gitRunIn(w.path, ['--no-optional-locks', 'status', '--porcelain', '-z']);
  if (!res.ok) return null;
  // -z: "XY path\0"; a rename/copy is followed by its old path. gitRun trims, so the first entry may have lost a leading space.
  const tokens = res.out.split('\0').filter(Boolean);
  const paths = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    paths.push(t[2] === ' ' ? t.slice(3) : t.slice(2));
    if (/[RC]/.test(t.slice(0, 2))) i++;
  }
  const gitDir = await worktreeGitDir(w.path);
  const targets = [...paths.slice(0, WT_STAT_MAX).map((p) => path.join(w.path, p)), ...(gitDir ? ['index', 'HEAD', path.join('logs', 'HEAD')].map((n) => path.join(gitDir, n)) : [])];
  const stamps = await mapLimit(targets, 8, async (p) => {
    if (p.endsWith(path.sep)) return latestMtime(p, 2); // an untracked directory: look inside it
    try { return (await fs.promises.stat(p)).mtimeMs; } catch { return 0; }
  }, 0);
  return { at: Date.now(), mtime: Math.max(0, ...stamps.map((s) => s || 0)), changed: paths.length };
};
const sweepWorktrees = async () => {
  if (wtSweeping) return;
  wtSweeping = true;
  let changed = false;
  let unseen = 0;
  try {
    const now = Date.now();
    const due = wtTracked.filter((w) => {
      const i = wtInfoCache.get(w.path);
      return !i || !isRecent(i.at, (now - i.mtime < WT_HOT_WINDOW_MS ? WT_HOT_TTL_MS : WT_COLD_TTL_MS) + 1, now);
    }).sort((a, b) => ((wtInfoCache.get(a.path) || {}).at || 0) - ((wtInfoCache.get(b.path) || {}).at || 0));
    unseen = due.filter((w) => !wtInfoCache.has(w.path)).length - WT_SWEEP_MAX;
    await mapLimit(due.slice(0, WT_SWEEP_MAX), 3, async (w) => {
      const prev = wtInfoCache.get(w.path);
      // A failed status (worktree being removed, git busy) keeps what was known and waits for its next turn.
      const next = (await scanWorktree(w)) || { at: Date.now(), mtime: prev ? prev.mtime : 0, changed: prev ? prev.changed : 0 };
      // Rebuild only for what the page shows differently: first sight, another file count, or working <-> idle.
      const activeNow = (i) => Date.now() - i.mtime < ACTIVE_WINDOW_MS;
      if (!prev || prev.changed !== next.changed || activeNow(prev) !== activeNow(next)) changed = true;
      wtInfoCache.set(w.path, next);
    });
  } catch (e) { console.error('worktree sweep failed', e && e.message); }
  finally {
    wtSweeping = false;
    if (changed) kick();
    // Right after a start nothing is known yet: keep sweeping without the pause until every worktree was seen once.
    setTimeout(sweepWorktrees, unseen > 0 ? 50 : WT_SWEEP_MS).unref?.();
  }
};

// requests.jsonl is append-only; the latest line for an id wins (merged over earlier lines).
// A "note" request is the owner's typed note sent alone: it settles no card, blocks no click and is left out of the per-card status.
const NOTE_TYPE = 'note';
let requestsMemo = { rows: null, value: [] };
const readRequests = () => {
  const rows = readJsonl(REQUESTS_FILE, (r) => (r && typeof r === 'object' && typeof r.id === 'string' ? r : null));
  if (requestsMemo.rows === rows) return requestsMemo.value;
  const byId = new Map();
  for (const r of rows) {
    const prev = byId.get(r.id) || {};
    byId.delete(r.id);
    byId.set(r.id, { ...prev, ...r, updatedAt: r.at || r.createdAt || prev.updatedAt });
  }
  const value = [...byId.values()]
    .filter((r) => r.type && r.target)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  requestsMemo = { rows, value };
  return value;
};

// The owner's click settles its card (docs/KNOWN-ISSUES.md, 8). A "decide" click sets the decision's status to the choice and a
// "to_decision" click labels the task, here, through the backlog CLI (the only writer of backlog files), so the card moves at
// once instead of waiting for the coordinator to remember. The request stays pending: the coordinator still acts on the answer.
// «Later» on an idea and back are applied the same way, and are done with that (writeIdea).
// Safety nets, for a CLI that is missing or fails:
//   - a decision whose latest "decide" request is done, or still open and fresh, is shown as closed whatever its file says;
//   - the write is tried again on later state builds (a few times, a minute apart) until the file agrees.
// Only for a click that was never applied: a decision opened again after its click was applied is open, and that click is spent
// (lib/decisions.js tells the two apart).
const SETTLE_RETRY_MS = 60 * 1000;
const SETTLE_MAX_TRIES = 5;
const SETTLE_BACKOFF_MS = 60 * 60 * 1000; // after them
const BACKLOG_TIMEOUT_MS = 20 * 1000;
const NEEDS_DECISION = 'needs-decision';
const LATER = 'later';
// A replay instance shows recorded state: it never writes to the backlog.
const SETTLE_ENABLED = !process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY && !reader.isReader;
const runBacklog = (args, isExpected = () => false, timeoutMs = BACKLOG_TIMEOUT_MS) => new Promise((resolve) => {
  const failed = (why) => { if (!isExpected(why)) console.error(`backlog ${args.slice(0, 3).join(' ')} failed: ${String(why).trim().split('\n')[0]}`); resolve({ ok: false, why }); };
  // where no child process can be started (a sandbox) execFile throws at once
  const command = backlogCommand(args);
  try { execFile(command.program, command.args, { cwd: config.repo, encoding: 'utf8', timeout: timeoutMs, windowsHide: true }, (err, _out, stderr) => (err ? failed(stderr || err.message) : resolve({ ok: true }))); }
  catch (e) { failed(e && e.message); }
});
const writeAnswer = async (request) => {
  const status = answeredStatus(request, readDetails()[request.target]);
  const isRefused = (why) => status !== request.choice && isRefusedStatus(why);
  const { ok, why } = await runBacklog(answerArgs(request.target, status), isRefused);
  return ok || (isRefused(why) && (await runBacklog(plainAnswerArgs(BACKLOG_DIR, request.target, status))).ok);
};
const settleWrite = async (request) => (request.type === 'decide' ? writeAnswer(request) : (await runBacklog(['task', 'edit', request.target, '--add-label', NEEDS_DECISION])).ok);
// A picked click on a decision whose resulting tasks are all Done is closed here (lib/finished-clicks.js): its card says which.
// merges: the merges on main (claimMerges rows); a labelled task made before the click counts once merged after it (TASK-664).
const closeFinishedClicks = (tasks, merges = []) => {
  if (!SETTLE_ENABLED) return;
  try {
    const statuses = new Map([...tasks.values()].map((t) => [String(t.id).toUpperCase(), t.status]));
    for (const { request, taskIds } of finishedClicks({ backlogDir: BACKLOG_DIR, clicks: [...latestClicks('decide').values()], statuses, mergedAt: mergeTimesOf(merges) })) {
      const message = i18n.translate(config.language, 'server.request.tasksDone', { ids: taskIds.join(', ') });
      // one by one: a click the coordinator closed meanwhile (rejected) is refused, and the others still close
      try { closeRequest(REQUESTS_FILE, { id: request.id, status: 'done', message, by: 'monitor' }); }
      catch (e) { console.error('could not close a finished click', request.target, e && e.message); }
    }
  } catch (e) { console.error('could not close a finished click', e && e.message); }
};
// «Later» on an idea, and back, is nothing but the label on its draft. True only when the file then says so: the draft may have
// been archived meanwhile, and a Backlog.md without this command may end without an error and without a write.
const applyIdeaLater = async (target, later) => {
  if (!SETTLE_ENABLED) return false;
  const { ok } = await runBacklog(['draft', 'edit', target, later ? '--add-label' : '--remove-label', LATER]);
  const written = ok && readSuggestions().some((idea) => idea.id === target && idea.deferred === later);
  if (ok && !written) console.error(`backlog draft edit ${target} ended without an error, and the draft does not show the change`);
  return written;
};
// «Dismiss» on an idea: the owner's reason goes into the draft's notes, then the draft is archived. True only when the draft
// is then gone from the drafts folder; the request stays for the coordinator otherwise.
// Both calls end within the 30 seconds a write may take (lib/requests.js WRITE_MAX_MS): after that the click is the coordinator's.
const IDEA_CALL_TIMEOUT_MS = 12 * 1000;
const archiveIdea = async (target, note) => {
  if (!SETTLE_ENABLED) return false;
  const reason = String(note || '').trim();
  // one argument with `=`: a reason that starts with a dash is not read as an option
  if (reason && !(await runBacklog(['draft', 'edit', target, `--append-notes=${reason}`], undefined, IDEA_CALL_TIMEOUT_MS)).ok) return false;
  const { ok } = await runBacklog(['draft', 'archive', target], undefined, IDEA_CALL_TIMEOUT_MS);
  const archived = ok && !readSuggestions().some((idea) => idea.id === target);
  if (ok && !archived) console.error(`backlog draft archive ${target} ended without an error, and the draft is still there`);
  return archived;
};
const ideasBeingWritten = new Map(); // id -> Later or not while its draft is written: the state shows it at once, and another click on the idea waits
const settling = new Set();
const settleTries = createSettleTries({ retryMs: SETTLE_RETRY_MS, maxTries: SETTLE_MAX_TRIES, backoffMs: SETTLE_BACKOFF_MS });
const canSettle = ({ target, id }) => {
  // the target is an argument of the backlog CLI: one that starts with a dash would be read as an option
  if (!SETTLE_ENABLED || settling.has(target) || String(target).startsWith('-')) return false;
  return settleTries.can(target, id);
};
// Notes that this click's answer reached the decision's file, once the file on disk really says so.
const noteApplied = (request) => {
  if (!SETTLE_ENABLED || request.type !== 'decide' || isApplied(STATE_DIR, request)) return;
  try { if (isClosedStatus(decisionStatus(BACKLOG_DIR, request.target))) rememberApplied(STATE_DIR, request); }
  catch (e) { console.error('could not note the applied decision', request.target, e && e.message); }
};
// Notes that a decision is open again after this click was applied to it.
const noteReopened = (request) => {
  try { rememberReopened(STATE_DIR, request); }
  catch (e) { console.error('could not note the reopened decision', request.target, e && e.message); }
};
// Resolves true when the backlog file now says what the owner chose.
const settleCard = async (request) => {
  if (!canSettle(request)) return false;
  settling.add(request.target);
  try {
    const ok = await settleWrite(request);
    if (ok) { settleTries.done(request.target); noteApplied(request); }
    else settleTries.failed(request.target, request.id);
    return ok;
  } finally { settling.delete(request.target); }
};
// The newest request of one type per target (readRequests is newest first).
const latestClicks = (type) => {
  const byTarget = new Map();
  for (const r of readRequests()) if (r.type === type && !byTarget.has(r.target)) byTarget.set(r.target, r);
  return byTarget;
};
const isFreshOpenRequest = (r) => ['pending', 'picked'].includes(r.status) && !isStaleRequest({ at: r.updatedAt }, Date.now(), config.requests.staleAfterHours);
// The owner's click stands as the answer once it is done, or while it is open and fresh. Not when the coordinator refused it,
// a newer click replaced it, or it sat unanswered past requests.staleAfterHours (then the card shows again: KNOWN-ISSUES, 1).
// The coordinator closing the request as rejected does NOT bring the card back: the click already is the answer.
const isAnswered = (request) => settledByOwner(request, { staleAfterMs: config.requests.staleAfterHours * 3600 * 1000 });

// A click that answered an earlier opening of its card: the decision was opened again after the click was applied, or the step was
// opened again after it (its createdAt), or its decision's id went to a new one. It settles nothing, blocks no new click, and the page does not get it. The file is read
// here, not taken from the build: a build that read it just before the click's own write would call that a reopening.
const spentClickCheck = () => {
  const read = new Map(); // one look per decision and check: the clicks are many, the decisions few
  const decisionOf = (id) => { if (!read.has(id)) read.set(id, decisionFacts(BACKLOG_DIR, id)); return read.get(id); };
  return spentCheck({ clicks: latestClicks('decide'), applied: appliedClicks(STATE_DIR), steps: readUserActions(), decisionOf });
};

// Branch tips and the set merged into main, read with two git calls and reused for a second (one state build).
// What git proves has shipped (lib/shipped.js): kept until a branch or tag moves; a slow or failing git keeps the old answer.
const shipped = createShipped({ run: (args) => gitRun(PROJECT, args), main: MAIN_BRANCH });
let refsCache = { at: 0, tips: new Map(), merged: new Set(), shipped: shipped.last() };
// Always `await branchRefs()` once before using the sync helpers below (isBranchMerged / isMerged read the cache).
const branchRefs = async () => {
  if (isRecent(refsCache.at, 1000)) return refsCache;
  const [tipsOut, mergedOut, proof] = await Promise.all([
    git(PROJECT, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads']),
    git(PROJECT, ['branch', '--merged', MAIN_BRANCH, '--format=%(refname:short)']),
    shipped.read(),
  ]);
  const tips = new Map(tipsOut.split('\n').filter(Boolean).map((l) => l.split(' ')));
  const merged = new Set(mergedOut.split('\n').map((l) => l.trim()).filter(Boolean));
  refsCache = { at: Date.now(), tips, merged, shipped: proof };
  return refsCache;
};

const isBranchMerged = (branch) => refsCache.merged.has(branch);
// A task's branch is named `task-12` in one project and `task/TASK-12` in another: accept every spelling.
const taskBranchNames = (id) => [`task/${id}`, `task/${id.toLowerCase()}`, id.toLowerCase(), id];

// Latest request per target, every open (pending/picked) one, plus the most recent closed ones.
const visibleRequests = (all) => {
  const seen = new Set();
  const latest = all.filter((r) => !seen.has(r.target) && seen.add(r.target));
  const open = latest.filter((r) => ['pending', 'picked'].includes(r.status));
  const closed = latest.filter((r) => !['pending', 'picked'].includes(r.status)).slice(0, CLOSED_REQUESTS_SHOWN);
  return [...open, ...closed].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
};

// Whether a Done task is in main, as git proves it (lib/shipped.js): true, false only when its branch has work of its own newer than
// main, null when a branch exists and nothing is proven (the page then says nothing about shipping). No task branch at all (an empty
// branch is none): true. Nothing proven from the branches, but a merge on main that names the task and was not reverted: true.
// merges: mainMerges() rows after claimMerges. Until git gave its first answer, the old rule: the first task branch that exists counts
// when it is an ancestor of main.
const isMerged = (id, merges = []) => {
  const { tips, merged, shipped: proof } = refsCache;
  if (proof.key) {
    const said = proof.tasks.get(id);
    if (said === '' && merges.some((m) => !m.undone && m.backlogId === id)) return true;
    return said === 'in' ? true : said === 'out' ? false : said === '' ? null : true;
  }
  for (const name of taskBranchNames(id)) {
    if (!tips.has(name)) continue;
    return merged.has(name);
  }
  return true;
};

const DEPLOY_FILE = path.join(STATE_DIR, 'deploy.json');
const DEFAULT_DEPLOY = { history: [] }; // nothing deployed yet: record-deploy.js fills it

const ensureDeployFile = () => {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(DEPLOY_FILE, `${JSON.stringify(DEFAULT_DEPLOY, null, 2)}\n`, { flag: 'wx' }); }
  catch (e) { if (e.code !== 'EEXIST') console.error('could not create deploy.json', e.message); }
};

// Branch names and backlog ids can differ (a branch named task/TASK-n can hold backlog TASK-m). The backlog id of a merge is,
// in order: "(backlog id TASK-n)" in the merge subject, the "TASK-n:" prefix of the merged branch tip, the subject's id.
const TASK_IN = /TASK-\d+(?:\.\d+)*/i;
const reverts = createRevertLookup({ readLog: (sha) => gitRun(PROJECT, ['log', sha, '--topo-order', '-E', '--grep=^This reverts commit ', '--format=%H%x1f%B%x1e', '--']) });
const withReverts = (rows, isUndone) => rows.map((m) => ({ ...m, undone: isUndone(m.sha) || isUndone(m.tip) }));
let mergesCache = { head: '', value: [] }; // without the reverts, which have a cache of their own
const mainMerges = async () => {
  const head = await git(PROJECT, ['rev-parse', MAIN_BRANCH]);
  if (!head) return [];
  if (mergesCache.head !== head) mergesCache = { head, value: await readMainMerges() };
  const { value } = mergesCache;
  return value.length ? withReverts(value, await reverts.of(head)) : value;
};
const readMainMerges = async () => {
  const rows = (await git(PROJECT, ['log', MAIN_BRANCH, '--first-parent', '--merges', '--format=%H%x1f%s%x1f%P%x1f%cI'])).split('\n').filter(Boolean)
    .map((l) => { const [sha, subject, parents, date] = l.split('\x1f'); return { sha, subject, tip: (parents || '').split(' ')[1] || '', date: date || '' }; });
  const tipSubjects = new Map();
  const tips = rows.map((r) => r.tip).filter(Boolean);
  for (let i = 0; i < tips.length; i += 200) {
    (await git(PROJECT, ['log', '--no-walk=unsorted', '--format=%H%x1f%s', ...tips.slice(i, i + 200)])).split('\n').filter(Boolean)
      .forEach((l) => { const [sha, s] = l.split('\x1f'); tipSubjects.set(sha, s); });
  }
  return rows.map((r) => {
    const annotated = r.subject.match(/backlog id (TASK-\d+(?:\.\d+)*)/i);
    const fromTip = (tipSubjects.get(r.tip) || '').match(/^(TASK-\d+(?:\.\d+)*)\b/i);
    const branchId = (r.subject.match(/^Merge (?:task\/)?(TASK-\d+(?:\.\d+)*)/i) || [])[1] || (mergedBranchOf(r.subject).match(/\bTASK-\d+(?:\.\d+)*\b/i) || [])[0] || '';
    const backlogId = (annotated?.[1] || fromTip?.[1] || branchId || '').toUpperCase();
    return { ...r, branchId: branchId.toUpperCase(), backlogId, annotated: !!annotated };
  });
};

// A commit that a file names, as its full hash, or '' (no hash, or git does not know it). Kept once found; that git
// does not know it is kept for a minute (a fetch can bring it).
const UNKNOWN_SHA_MS = 60 * 1000;
const fullShas = new Map(); // name -> { sha, until }
const fullShaOf = async (commit) => {
  const name = String(commit || '').toLowerCase();
  if (!/^[0-9a-f]{4,40}$/.test(name)) return '';
  const kept = fullShas.get(name);
  if (kept && Date.now() < kept.until) return kept.sha;
  const sha = await git(PROJECT, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  if (fullShas.size > 100) fullShas.clear();
  fullShas.set(name, { sha, until: sha ? Infinity : Date.now() + UNKNOWN_SHA_MS });
  return sha;
};

// The same merges as they stood in a deployed commit: a revert that came after it took nothing off what was deployed.
const mergesAt = async (commit) => {
  const rows = await mainMerges();
  const sha = rows.length ? await fullShaOf(commit) : '';
  return withReverts(rows, sha ? await reverts.of(sha) : undoneBy(''));
};

// Was a branch only put on its tip, which a merge on main then brought in (lib/merge-proof.js)? Asked only for such a branch of an open
// task, and once per tip.
const putOnTipCache = new Map();
const branchPutOnTip = async (branch, tip) => {
  const key = `${branch}|${tip}`;
  if (putOnTipCache.has(key)) return putOnTipCache.get(key);
  const { ok, out: reflog } = await gitRun(PROJECT, ['reflog', 'show', '--format=%H%x1f%gs', `refs/heads/${branch}`, '--']);
  if (!ok) return false; // git did not answer: asked again at the next build
  const upstream = /\x1fpull\b/.test(reflog) ? await git(PROJECT, ['for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`]) : '';
  const value = isPutOnTip({ reflog, branch, tip, main: MAIN_BRANCH, upstreamOf: () => upstream.trim() });
  if (putOnTipCache.size > 500) putOnTipCache.clear();
  putOnTipCache.set(key, value);
  return value;
};

// Backlog id a task branch really holds: its own unmerged "TASK-n:" commits, else the merge that brought it in. '' if unknown.
const heldIdCache = new Map();
const branchHeldId = async (branch) => {
  if (!branch || branch === 'detached') return '';
  const tip = refsCache.tips.get(branch);
  if (!tip) return '';
  const key = `${tip}|${mergesCache.head}`;
  if (heldIdCache.has(key)) return heldIdCache.get(key);
  const own = (await git(PROJECT, ['log', `${MAIN_BRANCH}..${tip}`, '--no-merges', '--format=%s'])).split('\n').map((s) => s.match(/^(TASK-\d+(?:\.\d+)*)\b/i)).find(Boolean);
  const merged = (await mainMerges()).find((m) => m.tip === tip);
  const id = (own?.[1] || merged?.backlogId || '').toUpperCase();
  if (heldIdCache.size > 500) heldIdCache.clear();
  heldIdCache.set(key, id);
  return id;
};

// Compares local main HEAD with the deployed commit: every first-parent merge in deployed..main is merged but not live yet.
// states: Done task id → 'pending' | 'deployed' (only tasks with a merge commit on main). Cached per (main HEAD, deployed commit, Done set).
let pendingCache = { key: '', value: [] };
const computePending = async (doneTasks, deployedCommit, titleOf, allTasks = []) => {
  const none = Object.assign([], { states: {}, known: false });
  if (!/^[0-9a-f]{4,40}$/i.test(deployedCommit || '')) return none;
  const head = await git(PROJECT, ['rev-parse', MAIN_BRANCH]);
  if (!head) return none;
  const ids = doneTasks.map((t) => t.id).sort().join(',');
  const refs = allTasks.filter((t) => t.refCommit).map((t) => `${t.id}:${t.refCommit}:${t.created_date}`).sort().join(',');
  const deployed = await fullShaOf(deployedCommit);
  if (deployed) await mergesAt(deployed); // before the key: a search for reverts that failed earlier may have its answer now
  const key = `${head}|${deployed || deployedCommit}|${ids}|${refs}|${reverts.generation()}`;
  if (pendingCache.key === key) return pendingCache.value;
  const value = [];
  const states = {};
  if (deployed) {
    const notLive = new Set((await git(PROJECT, ['rev-list', '--first-parent', `${deployed}..${MAIN_BRANCH}`])).split('\n').filter(Boolean));
    const merges = claimMerges(await mainMerges(), allTasks);
    const mergesLive = claimMerges(await mergesAt(deployed), allTasks);
    const offLive = new Set(mergesLive.filter((m) => m.undone).map((m) => m.sha)); // reverted in what is deployed
    const isWaiting = (m) => notLive.has(m.sha) || (offLive.has(m.sha) && !m.undone);
    for (const m of merges) {
      if (!isWaiting(m)) continue;
      value.push({ id: m.backlogId, title: titleOf(m.backlogId) || m.subject, commit: m.sha.slice(0, 7), subject: m.subject });
    }
    // One rev-list of everything the deployed commit contains (was: one `merge-base --is-ancestor` per Done task, ~380 git runs).
    const live = new Set((await git(PROJECT, ['rev-list', deployed])).split('\n').filter(Boolean));
    const isLive = (m) => !isWaiting(m) && live.has(m.sha);
    for (const t of doneTasks) { // merges are newest first; no merge = backlog-only task
      const merge = merges.find((m) => m.backlogId === t.id);
      if (merge) states[t.id] = isLive(merge) ? 'deployed' : 'pending';
      else if (mergesLive.some((m) => m.backlogId === t.id && live.has(m.sha))) states[t.id] = 'deployed'; // reverted on main since, and still live
    }
  }
  value.states = states;
  value.known = !!deployed;
  pendingCache = { key, value };
  return value;
};

const readDeploy = async (tasks) => {
  const d = readJson(DEPLOY_FILE);
  const commit = typeof d.commit === 'string' ? d.commit.trim() : '';
  const done = [...tasks.values()].filter((t) => t.status === 'Done');
  const pending = await computePending(done, commit, (id) => tasks.get(id)?.title || '', [...tasks.values()]);
  return {
    release: String(d.release || ''),
    commit,
    mainHead: await git(PROJECT, ['rev-parse', '--short', MAIN_BRANCH]),
    deployedAt: String(d.deployedAt || ''),
    // false when the deployed commit is missing from local git: the "not deployed" list can't be trusted then.
    commitKnown: pending.known,
    pending: [...pending],
    states: pending.states,
  };
};

// The "Today" card (lib/today.js). The server adds the two things that need the disk or git: when each closed decision's file last
// changed, and which tasks today's deploys put live. A task counts when its merge is in today's last deploy and was not in the
// last deploy before today (git alone decides, whenever the merge was made); with no earlier deploy on record, only merges made
// today count. A commit git does not know gives none.
// The merges git lists for a range of two commits, kept by range: the commits of a range never change, and a range git refused stays
// refused (an unknown commit) until the deploy record changes.
const rangeMerges = new Map();
const mergesInRange = async (range) => {
  if (rangeMerges.has(range)) return rangeMerges.get(range);
  const found = await gitRun(PROJECT, ['rev-list', '--merges', range]);
  if (rangeMerges.size > 50) rangeMerges.clear();
  rangeMerges.set(range, { ok: found.ok, out: found.out });
  return rangeMerges.get(range);
};
const readToday = async ({ agents, checks, tasks, decisions, usage, decideClicks = new Map() }) => {
  const now = Date.now();
  const start = startOfLocalDay(now);
  let files = new Map();
  try { files = decisionFiles(DECISION_DIR); } catch { /* cannot be listed: no times */ }
  const closed = decisions.filter((d) => d.open === false).map((d) => {
    let changedMs = NaN;
    try {
      const name = files.get(String(d.id).toLowerCase());
      if (name) changedMs = fs.statSync(path.join(DECISION_DIR, name)).mtimeMs;
    } catch { /* gone meanwhile */ }
    return { closed: true, changedMs: decisionClosedAt(decideClicks.get(d.id), changedMs) };
  });
  // Decisions archived today were closed today but no longer reach /api/state.decisions: count their files too.
  try {
    const idOfFile = new Map([...decisionFiles(ARCHIVED_DECISIONS_DIR)].map(([id, file]) => [file, id]));
    for (const file of fs.readdirSync(ARCHIVED_DECISIONS_DIR)) {
      if (!file.toLowerCase().endsWith('.md')) continue;
      const id = idOfFile.get(file);
      if (id && decisions.some((d) => String(d.id).toLowerCase() === id)) continue;
      closed.push({ closed: true, changedMs: decisionClosedAt(decideClicks.get(id), fs.statSync(path.join(ARCHIVED_DECISIONS_DIR, file)).mtimeMs) });
    }
  } catch { /* no archive folder */ }
  const records = deployRecords(readJson(DEPLOY_FILE));
  const todays = records.filter((record) => Date.parse(record.deployedAt) >= start);
  const earlier = records.find((record) => Date.parse(record.deployedAt) < start);
  const deployedTasks = [];
  if (todays.length) {
    const merges = claimMerges(await mergesAt(todays[0].commit), tasks.values()).filter((m) => m.backlogId);
    // With an earlier deploy, one git call names the merges that are in today's deploy and not in that one, whenever they were made.
    const unsafe = [todays[0].commit, earlier?.commit].some((commit) => String(commit || '').startsWith('-')); // read as an option
    const range = earlier ? `${earlier.commit}..${todays[0].commit}` : '';
    const added = earlier && !unsafe ? await mergesInRange(range) : { ok: false };
    if (added.ok) {
      const inDeploy = new Set(String(added.out).split('\n').filter(Boolean));
      deployedTasks.push(...merges.filter((m) => inDeploy.has(m.sha)).map((m) => m.backlogId));
    } else {
      const from = earlier ? Date.parse(earlier.deployedAt) : start; // the earlier commit is not known: merges since it was recorded
      for (const merge of merges.filter((m) => Date.parse(m.date) >= from)) {
        if (!(await isAncestor(merge.sha, todays[0].commit))) continue;
        if (earlier && await isAncestor(merge.sha, earlier.commit)) continue;
        deployedTasks.push(merge.backlogId);
      }
    }
  }
  return todaySummary({ now, agents, checks, gateRuns: readJson(path.join(STATE_DIR, 'gate-runs.json')), decisions: closed, deploys: records, deployedTasks, usage });
};

// The «Whole project» panel of the Agents tab (lib/project-totals.js): the gate counter (lib/gate-tally.js), every closed decision (the
// archive folder is only listed, its files are not read) and the agents, the archived ones counted once per archive run.
const readProjectTotals = ({ agents, decisions, usage }) => {
  let archivedDecisions = [];
  try {
    const idOfFile = new Map([...decisionFiles(ARCHIVED_DECISIONS_DIR)].map(([id, file]) => [file, id]));
    archivedDecisions = fs.readdirSync(ARCHIVED_DECISIONS_DIR).filter((file) => file.toLowerCase().endsWith('.md')).map((file) => idOfFile.get(file) || file);
  } catch { /* no archive folder */ }
  return projectTotals({ tally: readGateTally(STATE_DIR), decisions, archivedDecisions, agents, archivedAgents: archivedAgentRows, installedAt: usage?.activatedAt || '' });
};

// Timing data for the working-now panel: median durations of finished workers (by role+model) and of gate runs,
// the same medians split by kind of work (byKind: "role|model|task" for agents bound to a TASK-n, "role|model|side" for the rest: the
// page's usual time compares a run only with runs of its own kind; stage keeps role|model for the stage weights and the ETA),
// plus which tasks have a gate (verify.js) running right now. Cached briefly; the log scan is the only real cost.
// An agent's time is that of its first run (lib/run-legs.js): a resumed leg is in no median.
const GATE_LIVE_MS = 2 * 60 * 1000;
const MIN_TIMING_SAMPLES = 3; // the same rule as the gate estimate (lib/gate-estimate.js MIN_SAMPLES)
let timingCache = { at: 0, value: null };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const readTiming = (agents) => {
  if (timingCache.value && isRecent(timingCache.at, 4000)) return timingCache.value;
  const buckets = {}, kindBuckets = {}, jobBuckets = {};
  for (const a of Object.values(agents || {})) {
    const run = a && firstRunOf(a); // its time ends at endedAt: a later note moves updatedAt only (0.2.41)
    if (!run || run.status !== 'done') continue;
    const { ms } = run;
    if (!(ms >= 10000 && ms <= 6 * 3600 * 1000)) continue;
    if (run.waited) continue; // a task on Console credit that waited in between: its time holds the pause
    // A background job is not a model agent: it never joins a role and model median. Finished deploys give the deploy job its own usual time.
    if (a.kind === 'job' || a.jobKind || /^(job-|deploy-)/.test(a.id || '')) {
      if (a.jobKind === 'deploy' || /^deploy-/.test(a.id || '')) (jobBuckets.deploy = jobBuckets.deploy || []).push(ms);
      continue;
    }
    const key = `${a.role}|${a.model || ''}`;
    (buckets[key] = buckets[key] || []).push(ms);
    const kindKey = `${key}|${!a.sideOf && TASK_ID.test(String(a.task || '').toUpperCase()) ? 'task' : 'side'}`;
    (kindBuckets[kindKey] = kindBuckets[kindKey] || []).push(ms);
  }
  // A median of one or two runs is no usual time: one quick run made every later one "late" by 10x
  const stage = {};
  for (const [k, v] of Object.entries(buckets)) if (v.length >= MIN_TIMING_SAMPLES) stage[k] = { n: v.length, ms: Math.round(median(v)) };
  const byKind = {};
  for (const [k, v] of Object.entries(kindBuckets)) if (v.length >= MIN_TIMING_SAMPLES) byKind[k] = { n: v.length, ms: Math.round(median(v)) };
  const job = {};
  for (const [k, v] of Object.entries(jobBuckets)) if (v.length >= MIN_TIMING_SAMPLES) job[k] = { n: v.length, ms: Math.round(median(v)) };
  const logsDir = path.join(STATE_DIR, 'logs');
  const gateRunning = {};
  const gateDurations = [];
  let files = [];
  try {
    files = fs.readdirSync(logsDir).filter((f) => /^TASK-\d+(?:\.\d+)*\.log$/i.test(f)).map((f) => {
      const st = fs.statSync(path.join(logsDir, f));
      return { f, mtime: st.mtimeMs, birth: st.birthtimeMs, size: st.size };
    }).sort((a, b) => b.mtime - a.mtime);
  } catch { /* no logs yet */ }
  const tailOf = (f, size) => {
    const { fd } = openStateFile(path.join(logsDir, f));
    try { const len = Math.min(size, 3000); const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); return buf.toString('utf8'); } finally { fs.closeSync(fd); }
  };
  files.slice(0, 25).forEach((x) => {
    let tail = '';
    try { tail = tailOf(x.f, x.size); } catch { return; }
    // node --test prints duration_ms; for any other runner the gate's own closing line ("…: exit 0 in 12.3s") says it
    const d = tail.match(/duration_ms\s+([\d.]+)/);
    const closing = d ? null : tail.match(/^gate lane: \w+ .*: exit \S+ in ([\d.]+)s/m);
    if (d) gateDurations.push(Number(d[1]));
    else if (closing) gateDurations.push(Number(closing[1]) * 1000);
    else if (Date.now() - x.mtime < GATE_LIVE_MS) gateRunning[x.f.replace(/\.log$/i, '').toUpperCase()] = new Date(x.birth && x.mtime - x.birth < 20 * 60 * 1000 ? x.birth : x.mtime).toISOString();
  });
  const value = { stage, byKind, job, gate: { n: gateDurations.length, ms: gateDurations.length >= MIN_TIMING_SAMPLES ? Math.round(median(gateDurations)) : 0 }, gateRunning };
  timingCache = { at: Date.now(), value };
  return value;
};

// ---- Working now: where each active task stands in the pipeline ----
// Steps: 0 build → 1 review → 2 task gate → 3 merge → 4 full gate (MAIN) → 5 deploy → 6 verified live.
// A task with no task branch, no merge and no gate pass or failure on record (monitor-only work) is `local`: only build → review →
// done (step 2), no gate/merge/deploy.
// A task whose backlog status is Done is always finished, whatever gate/merge/deploy records exist.
// state: 'run' (someone is on it now) | 'wait' (next up, nobody on it yet) | 'fail' | 'done' (whole pipeline finished).
// Worked out from agents.json (role/status), checks.json (task gate + MAIN gate), main's merges and deploy.json.
const PIPE_RECENT_MS = 30 * 60 * 1000;
// An agent whose task was merged is not "finished" while it still works: it gave a sign a moment ago, or it
// waits on its own background job (hooks/record-agent.js keeps such a row working and marks it waitingBackground).
const MERGE_QUIET_MS = 3 * 60 * 1000;
const stillWorksAfterMerge = (a, now = Date.now()) => !!a.waitingBackground || now - lastActivityMs(a) < MERGE_QUIET_MS;

// The permission an agent's row waits for (lib/agent-activity.js puts it on the row).
const permissionOf = (a) => (a.status === 'working' && a.waitingPermission ? { permission: a.waitingPermission } : {});
// The waits that have no row to stand on: the main sessions', and an agent's that the monitor has no row for.
const rowlessWaits = (agents) => {
  const rows = new Set(Object.values(agents).map((a) => a?.agentId).filter(Boolean));
  return readWaits(STATE_DIR).filter((wait) => !rows.has(wait.agent)).map(({ session, agent, tool, at }) => ({ id: `${session.slice(0, 8)}${agent ? `.${agent.slice(0, 8)}` : ''}`, ...(agent ? { agent: true } : {}), tool, at }));
};
// It delivered its report and only waits on that job: its row stays, but it is not an agent at work (decision-339), so it is not counted
// and wears no stall badge. The launch limit reads the same two facts (lib/agent-limit.js).
const handedBackOf = (a) => {
  if (a.status !== 'working') return {};
  const beat = beatOf(STATE_DIR, a); // the trail is newer than the row, which the sweep brings up to date only later
  return withBeat(a, beat).waitingBackground && beat?.reported ? { handedBack: true } : {};
};
// An open task with nobody on it, nothing merged and no gate running leaves «working now» after this long: an In Progress task
// parked for days (waiting on testers) or left after its last agent read as running work. A wait the coordinator said (waitingOn on
// the task's newest agent row) keeps the row: it is not idle, it waits until that task is Done.
const PIPE_IDLE_MS = 6 * 60 * 60 * 1000;
// A job that ended while its result is not known here: who gets it, for the page's own words.
const unknownResult = (a) => (resultGoesTo(a) ? { noResult: resultGoesTo(a) } : {});
// What an agent reported about its own progress: a whole number 0-100 and a short line; anything else in the file is left out.
// expectedMs: the time the coordinator set for this run, whole minutes from 1 to 360 (any other value is dropped).
// waitingOn: the task the coordinator said this run's task waits on (a TASK-n; anything else, "none" included, is dropped).
const reportedProgress = (a) => ({
  ...(typeof a.waitingOn === 'string' && /^TASK-\d+(?:\.\d+)*$/i.test(a.waitingOn.trim()) ? { waitingOn: a.waitingOn.trim().toUpperCase() } : {}),
  ...(Number.isInteger(a.progress) && a.progress >= 0 && a.progress <= 100 ? { progress: a.progress } : {}),
  ...(isExpectedMs(a.expectedMs) ? { expectedMs: a.expectedMs } : {}),
  ...(typeof a.step === 'string' && a.step.trim() ? { step: a.step.trim().slice(0, 80) } : {}),
});
// A run on the owner's Console credit (lib/credit-claims.js): which of the task's runs is on (build, review, fix) and since when.
// The reason an agent was started on the subscription past Console credit first ([sub: reason], lib/credit-first.js), for its row (TASK-659).
const creditReasonOf = (a) => (a.credit !== true && typeof a.creditReason === 'string' && a.creditReason ? { creditReason: a.creditReason.slice(0, 80) } : {});
const creditStep = (a) => (a.credit === true ? { credit: true, stepKind: a.stepKind || 'build', stepAt: a.stepAt || a.startedAt || '', ...(a.hasWaited === true ? { hasWaited: true } : {}), ...(typeof a.notStarted === 'string' ? { notStarted: a.notStarted } : {}) } : {});
// A finished side-work agent stays on its card for 3 minutes: the report step for the first minute, then handed over.
const LOOSE_KEEP_MS = 3 * 60 * 1000;
const LOOSE_REPORT_MS = 60 * 1000;
// A recorded time in ms; 0 for a missing or unreadable one (Date.parse(0) is the year 2000, not "no time").
const timeMs = (value) => Date.parse(value || '') || 0;
// A 'running' record with a gate behind it: its lock is held, a remote one's waiter lives, or it began a moment ago (the locks are
// read every 5 seconds).
const isGateAlive = (c, liveGates, now) => !!c && c.result === 'running' && (liveGates.has(c.task) || gateResult.isLiveRemote(c) || isRecent(timeMs(c.startedAt || c.queuedAt), 20000, now));
const ancestorCache = new Map();
const isAncestor = async (a, b) => {
  const key = `${a}|${b}`;
  if (ancestorCache.has(key)) return ancestorCache.get(key);
  // commits come from recorded checks and deploys too: one that starts with "-" would be read as an option
  const ok = ![a, b].some((commit) => String(commit).startsWith('-')) && await gitOk(PROJECT, ['merge-base', '--is-ancestor', a, b]);
  if (ancestorCache.size > 500) ancestorCache.clear();
  ancestorCache.set(key, ok);
  return ok;
};
const isDeployAgent = (a) => /^deploy-/.test(a.id || '');
const FAILED_RUN_MS = 24 * 3600 * 1000;
// AgentDesk ran a step of the merge chain in this project, the project set a gate command of its own, or an agent ran on this task. Without any, a task merged by hand would wait here
// for ever for a MAIN gate that nobody runs: it is on «Remaining» instead, as merged with a status nobody updated.
const hasChainRecord = ({ checks, deploy, taskAgents }) => config.gate.hasOwnLanes || Object.keys(checks).length > 0 || Boolean(deploy.commit) || taskAgents.length > 0;
const ROW_RANK = { run: 0, fail: 1, wait: 2, done: 3 };
const byUrgency = (a, b) => ROW_RANK[a.state] - ROW_RANK[b.state] || b.step - a.step || String(b.lastActivity).localeCompare(String(a.lastActivity));
// The facts of the work watch's last look (scheduler.stopFacts): «Remaining» says a task waits for the merge only while a gate or batch
// holds or queues it (lib/gate-members.js holdsForMerge).
let lastHoldFacts = null;
// Is the batch's merge process still the one it started? As lib/auto-gate.js asks: the pid lives and its start time is the one on record
// (a pid used again by another process is no batch); a start that cannot be told counts for as long as any gate may run. The start time is
// asked of the system at most every BATCH_LOOK_MS for one pid.
const BATCH_LOOK_MS = 30 * 1000;
let batchLook = { key: '', at: 0, alive: false };
const batchAlive = (running, now = Date.now()) => {
  const key = `${running.pid}|${running.procStart || ''}|${running.startedAt || ''}`;
  if (batchLook.key === key && now - batchLook.at < BATCH_LOOK_MS) return batchLook.alive;
  let alive = false;
  if (pidAlive(running.pid)) {
    let same = null;
    try { same = sameStart(running.procStart, startOfPid(running.pid) || '', running.startFormat); } catch { same = null; }
    alive = same === true || (same === null && !(now - (Date.parse(running.startedAt) || 0) > MAX_UNVERIFIED_HOLD_MS));
  }
  batchLook = { key, at: now, alive };
  return alive;
};
// The server's own batch (lib/auto-gate.js) while its merge process lives, and the tasks its log already put out of it (TASK-698).
const liveBatchRun = () => {
  const none = { batchRun: null, outOfBatch: new Set() };
  const running = (readStateJsonOr(path.join(STATE_DIR, 'auto-gate.json'), {}) || {}).running;
  if (!running || !running.key || !Array.isArray(running.tasks) || !batchAlive(running)) return none;
  let log = '';
  try { log = fs.readFileSync(path.join(STATE_DIR, 'logs', 'auto-gate.log'), 'utf8'); } catch { /* nothing printed yet */ }
  return { batchRun: running, outOfBatch: outOfRun(log) };
};
const buildPipeline = async ({ tasks, agents, checks, merges, deploy, worktrees = [], mergedOpen = new Map(), taskWaits = {}, batchRun = null, outOfBatch = new Set() }) => {
  const now = Date.now();
  const liveGates = new Set((machineCache && machineCache.gateIds) || []);
  const gateRunning = (c) => isGateAlive(c, liveGates, now);
  // a gate waiting for the machine lock (phase 'queued', no startedAt yet) is no run: its row waits, with the wait's clock
  const gateQueued = (c) => gateRunning(c) && c.phase === 'queued';
  const fresh = (a) => a.status === 'working' && !isGoneAgent(a, now, agents);
  const list = Object.values(agents).filter((a) => a && typeof a === 'object' && typeof a.id === 'string');
  const byTask = new Map();
  for (const a of list) {
    for (const id of tasksOf(a)) if (TASK_ID.test(id)) byTask.set(id, [...(byTask.get(id) || []), a]);
  }
  const pendingShas = new Set((deploy.pending || []).map((p) => p.commit));
  const ids = new Set();
  for (const t of tasks.values()) if (t.status === 'In Progress') ids.add(String(t.id).toUpperCase());
  // A recent agent brings in a Done task (its finished pipeline stays a while), never a task that is not In Progress: a paused
  // To Do task whose agent was stopped showed as "building".
  for (const [id, ags] of byTask) if (tasks.get(id)?.status === 'Done' && ags.some((a) => fresh(a) || now - timeMs(a.updatedAt) < PIPE_RECENT_MS)) ids.add(id);
  // A failed run on a task whose status was never moved (To Do, or one of the project's own) shows in red for a day, like a failed gate:
  // it was in no list and no alert. Afterwards «Remaining» still says how the last run ended.
  for (const [id, ags] of byTask) {
    const stage = tasks.has(id) && !['In Progress', 'Done'].includes(tasks.get(id).status) && !ags.some(fresh) ? stageFromRuns(ags) : null;
    if (stage && stage.state === 'fail' && now - timeMs(stage.since) < FAILED_RUN_MS) ids.add(id);
  }
  for (const c of Object.values(checks)) if (c && TASK_ID.test(c.task || '') && gateRunning(c)) ids.add(c.task);
  // every task a live gate or the server's running batch holds, not only the one its record is filed under (lib/gate-members.js)
  const members = gateMembers({ checks, gateRunning, batchRun, outOfBatch, isMerged: (id) => mergedOpen.has(id) || tasks.get(id)?.status === 'Done' });
  for (const id of members.keys()) if (TASK_ID.test(id) && tasks.get(id) && tasks.get(id).status !== 'Done') ids.add(id);
  for (const p of deploy.pending || []) if (TASK_ID.test(p.id || '')) ids.add(p.id);
  // A task already merged into main but not Done yet is on its merge chain: it needs its row, or «Remaining» would call it "not started".
  for (const id of mergedOpen.keys()) if (TASK_ID.test(id) && tasks.get(id) && tasks.get(id).status !== 'Done') ids.add(id);
  const main = checks.MAIN || null;
  // A full gate that failed on an older main: commits landed after it (often the fix), so its failure is not main's state any
  // more; the rows say the gate must run again instead of showing it as today's failure.
  const headShort = String(deploy.mainHead || '').slice(0, 7);
  // The newest commit of main that a merge's full gate passed (gate-ledger.jsonl, local or remote): every merge in it needs no
  // MAIN gate of its own. A pass on the exception «main fails these tests too» (fullGate 'fail') is no full pass.
  let gatedMerge = null;
  for (const pass of passesOf(STATE_DIR, 20)) {
    if (pass.fullGate === 'pass' && headShort && await isAncestor(pass.commit, headShort)) { gatedMerge = pass; break; }
  }
  const mainStale = !!(main && main.commit && headShort && String(main.commit).slice(0, 7) !== headShort);
  // progress / step: what the agent itself reported (agent.js --progress, the monitor_progress tool); absent when it reported nothing
  // alsoTasks: the agent's tasks beside the one whose row this is
  const agentView = (a, rowId) => (a ? { id: a.id, role: a.role, ...creditStep(a), ...creditReasonOf(a), ...(tasksOf(a).some((id) => id !== rowId && TASK_ID.test(id)) ? { alsoTasks: tasksOf(a).filter((id) => id !== rowId && TASK_ID.test(id)) } : {}), ...(a.sideOf ? { sideOf: a.sideOf } : {}), model: a.model || '', ...(jobHost(a, config.remoteHosts) ? { host: jobHost(a, config.remoteHosts) } : {}), note: a.note || '', startedAt: a.startedAt || '', ...handedBackOf(a), ...(!handedBackOf(a).handedBack && stallOf(a) ? { stall: stallOf(a) } : {}), ...permissionOf(a), ...unknownResult(a), ...reportedProgress(a) } : null);
  const rows = [];
  const unclosed = new Set(); // merged by hand, status not updated, and nothing of it was run through AgentDesk
  for (const id of ids) {
    const t = tasks.get(id);
    if (!t) continue;
    if (t.status !== 'Done' && mergedOpen.has(id) && !hasChainRecord({ checks, deploy, taskAgents: byTask.get(id) || [] })) { unclosed.add(id); continue; }
    // an agent on several tasks is drawn once, on the row of its main one: here it only keeps the task from looking free
    const isElsewhere = (a) => fresh(a) && String(a.task || '').toUpperCase() !== id;
    const elsewhere = (byTask.get(id) || []).some(isElsewhere);
    const ags = (byTask.get(id) || []).filter((a) => !isElsewhere(a)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const work = ags.filter((a) => !isDeployAgent(a));
    const dep = ags.find((a) => fresh(a) && isDeployAgent(a));
    // the task's branch: named after it, named by the task itself, or the worktree its agents declared (lib/task-refs.js)
    const branch = taskBranchOf({ id, names: taskBranchNames(id), task: t, tips: refsCache.tips, agents: ags, worktrees, mainBranch: MAIN_BRANCH });
    const tip = branch ? refsCache.tips.get(branch) || '' : '';
    const putOnTip = t.status !== 'Done' && !!tip && merges.some((m) => m.tip === tip) && await branchPutOnTip(branch, tip);
    const merge = taskMergeOf({ id, branch, tip, refCommit: t.refCommit || '', merges, task: t, putOnTip, tipMerged: !!branch && isBranchMerged(branch) });
    // An agent that started after the task's merge only names the task (the merge holds its code): it must not pull the row back to
    // "building 1%"; the row stays at the merge step or later.
    // A task reopened after its merge stays at the merge step too (its new work is a new merge once it lands).
    const afterMerge = (a) => !!merge && timeMs(a.startedAt) > timeMs(merge.date);
    const live = work.filter((a) => fresh(a) && !afterMerge(a));
    // Only a builder or a reviewer moves the row's step. A planner or a researcher takes a waiting row only when neither is on it
    // (below); beside one, and always beside a job, it is listed under the row (`also`).
    const rev = live.find((a) => movesTask(a) && a.role === 'reviewer');
    const exec = live.find((a) => movesTask(a) && a.role === 'executor');
    const deployed = !!merge && deploy.commitKnown && !pendingShas.has(merge.sha.slice(0, 7));
    const check = checks[id] || null;
    // the run that says where the task stands (lib/task-stage.js), and the newest row of any kind for the note
    const last = stageRuns(work)[0] || null;
    const stage = stageFromRuns(work);
    const newestRow = work[0] || null;
    const stoppedRun = (last || newestRow || {}).status === 'stopped';
    // a run that only merged main leaves the step alone, but a gate from before it says nothing about the branch as it is now
    const lastAt = last ? timeMs(buildsAndReviews(work)[0].updatedAt) : 0;
    const checkAt = check ? timeMs(check.finishedAt) : 0;
    let step = 0, state = 'wait', agent = null, since = '', lane = '', gate = '', staleGate = null;
    let fromRun = null; // the run that put the row at its step, when no gate or merge record did
    let queued = false;
    let gatedCommit = ''; // the merge gate's commit that lets the row skip the MAIN gate
    // in a gate filed under another task of its batch, or in the server's running batch between two gates: gate names that task
    const member = gateRunning(check) ? null : members.get(id) || null;
    const memberCheck = member && member.check;
    if (gateQueued(check)) { step = 2; state = 'wait'; since = check.queuedAt || ''; lane = check.lane || 'fast'; gate = id; queued = true; }
    else if (gateRunning(check)) { step = 2; state = 'run'; since = check.startedAt; lane = check.lane || 'fast'; gate = id; }
    else if (memberCheck && gateQueued(memberCheck)) { step = 2; state = 'wait'; since = memberCheck.queuedAt || ''; lane = memberCheck.lane || 'full'; gate = String(memberCheck.task).toUpperCase(); queued = true; }
    else if (memberCheck) { step = 2; state = 'run'; since = memberCheck.startedAt || ''; lane = memberCheck.lane || 'full'; gate = String(memberCheck.task).toUpperCase(); }
    else if (member) { step = 2; state = 'run'; since = member.since; lane = 'full'; gate = member.gate; }
    // The merge chain wins: once the task's branch is in main, an executor still working on it (finishing its report,
    // or waiting on its own background job) must not pull the row back to "building 18%, late" beside the MAIN gate. It is only
    // attached to the row (below) so the row still names who works.
    else if (rev && !merge) { step = 1; state = 'run'; agent = rev; since = rev.startedAt; }
    else if (exec && !merge) { step = 0; state = 'run'; agent = exec; since = exec.startedAt; }
    else if (deployed) {
      const depDone = ags.find((a) => isDeployAgent(a) && a.status === 'done');
      step = 6; state = t.status === 'Done' || depDone ? 'done' : 'wait'; since = deploy.deployedAt || '';
      if (depDone) agent = depDone;
    } else if (merge) {
      const covers = !!(main && main.commit) && await isAncestor(merge.sha, main.commit);
      // not when a MAIN gate that covers the merge failed after that pass
      const gated = !!gatedMerge && await isAncestor(merge.sha, gatedMerge.commit) && !(covers && main.result === 'failed' && timeMs(main.finishedAt) > timeMs(gatedMerge.at));
      if (dep) { step = 5; state = 'run'; agent = dep; since = dep.startedAt; }
      else if (covers && gateQueued(main)) { step = 4; state = 'wait'; since = main.queuedAt || ''; lane = main.lane || 'full'; gate = 'MAIN'; queued = true; }
      else if (covers && gateRunning(main)) { step = 4; state = 'run'; since = main.startedAt; lane = main.lane || 'full'; gate = 'MAIN'; }
      else if (covers && main.result === 'passed') { step = 5; state = 'wait'; since = main.finishedAt || ''; }
      else if (gated) { step = 5; state = 'wait'; since = gatedMerge.at; gatedCommit = gatedMerge.commit.slice(0, 8); }
      else if (covers && main.result === 'failed' && !mainStale) { step = 4; state = 'fail'; since = main.finishedAt || ''; gate = 'MAIN'; }
      else if (covers && main.result === 'failed') { step = 4; state = 'wait'; since = main.finishedAt || ''; staleGate = { commit: String(main.commit).slice(0, 8), head: headShort, at: main.finishedAt || '' }; }
      else { step = 4; state = 'wait'; }
    } else if (check && check.result === 'passed' && checkAt >= lastAt) { step = 3; state = 'wait'; since = check.finishedAt; }
    else if (check && check.result === 'failed' && checkAt >= lastAt) { step = 2; state = 'fail'; since = check.finishedAt; gate = id; }
    else if (check && check.result === 'stopped' && checkAt >= lastAt) { step = 2; state = 'wait'; since = check.finishedAt; } // stopped on purpose: waits for a new run, no failure
    else if (stage) { ({ step, state, since } = stage); fromRun = stage.run; if (state === 'fail') agent = last; }
    // a working agent of a merged task rides along on its merge-chain row (it does not change the step or the state)
    if (merge && !agent && state !== 'done') agent = live.find((a) => a.role !== 'reviewer' && !a.sideOf) || rev || null;
    // A gate that ran on the task (checks.json names it) shows it has code to gate, whatever its branch is called: without this a
    // failed gate on a branch the monitor does not recognise never turned the row red. A finished task stays as it was.
    const gated = t.status !== 'Done' && (gateRunning(check) || !!member || ['passed', 'failed'].includes(check && check.result));
    const local = !branch && !merge && !gated;
    if (local && state !== 'done' && !gateRunning(check) && !member) {
      // Monitor-only task: three steps, nothing to gate, merge or deploy.
      step = 0; state = 'wait'; agent = null; since = '';
      if (rev) { step = 1; state = 'run'; agent = rev; since = rev.startedAt; }
      else if (exec) { step = 0; state = 'run'; agent = exec; since = exec.startedAt; }
      else if (stage) { ({ step, state, since } = stage); fromRun = stage.run; if (state === 'fail') agent = last; }
    }
    // Nobody moves the task, but a planner or a researcher works on it now: the row runs and shows that agent, so it neither reads as
    // idle nor lists the task twice. `aside`: the step stays where it was, and the agent's progress and clock are its own, not the
    // step's. A failed step stays red, and from «waiting for merge» on the merge chain keeps the row. A background job is not enough:
    // it reports no progress, and a gate or a deploy already shows through its own record. With several, one that still reports
    // beats a silent one, then the latest started.
    let aside = false;
    if (t.status !== 'Done' && state === 'wait' && !queued && !merge && !agent && step < 3) {
      const helpers = live.filter((a) => ['planner', 'researcher'].includes(a.role) && !a.sideOf && !isJob(a))
        .sort((a, b) => Number(!!stallOf(a)) - Number(!!stallOf(b)) || String(b.startedAt).localeCompare(String(a.startedAt)));
      if (helpers.length) { aside = true; state = 'run'; agent = helpers[0]; since = agent.startedAt || ''; }
    }
    // Waiting on another task (lib/waiting-on.js): the row keeps its pipeline state and names the task it waits on.
    const said = saidWaitOf(ags);
    const beforeGate = !merge && !(check && check.result && checkAt >= lastAt);
    const waits = t.status === 'Done' ? [] : waitsOf({ row: { id, state, beforeGate, stopped: stoppedRun, busy: ags.some(fresh) || gateRunning(check) || !!member }, said, dependencies: t.dependencies, tasks });
    // A wait the coordinator said keeps the row on screen past the idle cut below: the task is not idle, it waits (until that task is Done).
    const saidWait = !!waits.length && waits[0] === taskRefOf(said);
    if (t.status === 'Done') { state = 'done'; step = local ? 2 : 6; agent = null; gate = ''; lane = ''; since = since || (last ? last.updatedAt : '') || t.updated_date || ''; }
    const lastActivity = Math.max(lastAt, checkAt, ...ags.map((a) => timeMs(a.updatedAt)), timeMs(since));
    // A finished pipeline stays on screen for a while, then leaves; so does an idle task nobody touched today.
    if (state === 'done' && now - lastActivity > PIPE_RECENT_MS) continue;
    if (elsewhere && state !== 'done' && !agent && !ags.some(fresh) && !merge && !gateRunning(check) && !member) continue;
    if (state === 'wait' && !agent && !ags.some(fresh) && !merge && !gateRunning(check) && !member && !saidWait && now - lastActivity > PIPE_IDLE_MS) continue;
    const starts = ags.map((a) => timeMs(a.startedAt)).filter(Boolean);
    // every other agent working on the task right now (a reviewer beside the executor): the row shows the chosen one in its cells and
    // these as sub-rows, so no working agent is counted in the header but missing from the table
    const also = state === 'done' ? [] : ags.filter((a) => fresh(a) && a !== agent && !(agent && a.id === agent.id)).sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt))).map((a) => agentView(a, id));
    // What a waiting row says: the recorded wait (lib/task-waits.js) when there is one, so it waits for a review only when that is
    // recorded. A run that ended with no passing verdict is a hand-back: nothing on record says what comes after it.
    // A recorded wait is left out once it may have stopped being true: it was set before the row's latest step, it is for a review
    // the row is past, or a gate runs that includes the task (checks.json files a batch under one of its tasks only).
    const onRecord = taskWaits[t.id];
    const stepAt = timeMs(since || merge?.date);
    const isOutdated = isOutdatedWait(onRecord, { stepAt, step, inRunningGate: gateRunning(check) || !!member });
    const recordedWait = state === 'wait' && !queued && !staleGate && !isOutdated ? onRecord : undefined;
    const handedAt = state === 'wait' && !recordedWait && step >= 1 && fromRun?.status === 'done' && fromRun.verdict !== 'pass' ? since : '';
    rows.push({
      id, title: String(t.title || ''), status: t.status || '', step, state, lane, gate, local,
      ...(aside ? { aside } : {}),
      ...(queued && state === 'wait' ? { queued: true } : {}),
      agent: agentView(agent, id), ...(also.length ? { also } : {}), lastNote: newestRow ? newestRow.note || '' : '', since: since || '',
      startedAt: starts.length ? new Date(Math.min(...starts)).toISOString() : '',
      lastActivity: lastActivity ? new Date(lastActivity).toISOString() : '',
      commit: merge ? merge.sha.slice(0, 7) : (check && check.commit) || (t.refCommit || '').slice(0, 7),
      ...(gatedCommit && step === 5 ? { gatedCommit } : {}),
      branch: branch || '',
      // the last agent was stopped (TaskStop, or closed by hand): nobody is on the task, it waits for the coordinator
      // a task gate stopped on purpose is the same: nobody is on it (0.2.41: it showed the clock of a row waiting for its next step)
      ...((stoppedRun && state === 'wait' && !agent && !ags.some(fresh)) || (!local && state === 'wait' && step === 2 && check && check.result === 'stopped' && checkAt >= lastAt) ? { stopped: true } : {}),
      // a finished row says «deployed» only with a record of it: its merge is in the deployed commit, or a deploy run of it ended well
      ...(state === 'done' && !local && (deployed || ags.some((a) => isDeployAgent(a) && a.status === 'done')) ? { live: true } : {}),
      ...(recordedWait ? { recordedWait: { on: recordedWait.on, target: recordedWait.target, why: recordedWait.why, until: recordedWait.until } } : {}),
      ...(handedAt ? { handedAt } : {}),
      // the review it waits for is a second one: an executor ran again after the last review
      ...(step === 1 && state === 'wait' && stage && stage.rereview ? { rereview: true } : {}),
      // the build it waits for is a fix: the last review asked for changes
      ...(step === 0 && state === 'wait' && stage && stage.fix ? { fix: true } : {}),
      // its own work is finished and it waits on this open task (an hourglass on the page, never the pause icon)
      ...waitFieldsOf(waits),
      // the full gate failed on an older main (commits since): it has to run again before the deploy
      ...(staleGate ? { staleGate } : {}),
      // how long each finished step took, from the records; null where there is none (lib/stage-times.js)
      times: stageTimes({ agents: ags, check, merge, fullGate: merge && main && main.commit && await isAncestor(merge.sha, main.commit) ? main : null, local }),
    });
  }
  rows.sort(byUrgency);
  // Agents with no backlog task (coordinator side jobs): live ones, plus ones that finished in the last LOOSE_KEEP_MS
  // so the card can show its last steps (report, then handed over) before it leaves. status + endedAt let the page pick the step.
  const endedMs = (a) => timeMs(a.endedAt || a.updatedAt);
  const justEnded = (a) => ['done', 'failed', 'stopped'].includes(a.status) && now - endedMs(a) < LOOSE_KEEP_MS;
  const loose = list.filter((a) => (fresh(a) || justEnded(a)) && !TASK_ID.test(String(a.task || '').toUpperCase()))
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
    .map((a) => ({ ...agentView(a), ref: a.task || '', status: a.status, live: a.status === 'working',
      ...(a.status === 'working' ? {} : { endedAt: new Date(endedMs(a)).toISOString(), keepMs: LOOSE_KEEP_MS, reportMs: LOOSE_REPORT_MS }) }));
  return { rows, loose, unclosed };
};

// Agents archive: finished entries older than 24h move to state/archive/ (lib/archive-agents.js); checked every 6h.
let archivedAgentsCount = 0;
let archivedAgentRows = 0; // of them, the rows that are agents (not job rows): the «Whole project» panel
// Rows of agents that ended without a stop event (interrupted, dead): closed from the trail their hooks leave (lib/ended-agents.js).
// The same sweep copies each working agent's last sign of life into its row as lastActivity (lib/agent-activity.js).
const ENDED_AGENTS_SWEEP_MS = 60 * 1000;
const REOPEN_WITHIN_MS = 24 * 60 * 60 * 1000; // how long an agent the monitor closed by itself can come back
let lastSweepAt = 0;
// The machine may have slept, and every agent on it: before this server started, or before a sweep that comes minutes late.
let awakeSince = Date.now();
let wokeAt = 0; // the second of the two only, for the silence notices: a start of the server is no sleep, and what was silent before it still is
const runEndedAgentsSweep = async () => {
  const sweptAt = Date.now();
  if (lastSweepAt && sweptAt - lastSweepAt > 3 * ENDED_AGENTS_SWEEP_MS) { awakeSince = wokeAt = sweptAt; noteAway(STATE_DIR, lastSweepAt, sweptAt); }
  lastSweepAt = sweptAt;
  // before the rows are brought up to date, so that a wait that is dropped leaves its row in the same sweep
  if (WRITES_ENABLED) try { pruneWaits(STATE_DIR, { root: config.root }); } catch (e) { console.error('agent activity sweep failed', e && e.message); }
  try { refreshActivity({ stateDir: STATE_DIR }); } catch (e) { console.error('agent activity sweep failed', e && e.message); }
  try {
    const closed = closeEndedAgents({ stateDir: STATE_DIR, awakeSince });
    if (closed.length) console.error(`${new Date().toISOString()} closed agent rows that ended without a word: ${closed.map((id) => named(id)).join(', ')}`);
    pruneAsked(STATE_DIR, { root: config.root });
    let rows = null; // null: the file is missing or cannot be read, so nothing is known of any agent
    try { rows = Object.values(readStateJson(path.join(STATE_DIR, 'agents.json'))); } catch { /* the next sweep looks again */ }
    if (rows) pruneBeats(STATE_DIR, (agentId) => rows.some((row) => row && row.agentId === agentId && (row.status === 'working' || (closedByMonitor(row) && sweptAt - Date.parse(row.endedAt) < REOPEN_WITHIN_MS))), { root: config.root });
  } catch (e) { console.error('ended-agents sweep failed', e && e.message); }
  // a replay instance shows another folder and must never post into the real feed
  // before the silence notices: a job that ended needs none, and neither does one that runs and says nothing
  if (!process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY) try {
    const ended = await sweepJobs(config);
    if (ended.length) console.error(`${new Date().toISOString()} closed background job rows whose shell has ended: ${ended.map((id) => named(id)).join(', ')}`);
  } catch (e) { console.error('background jobs sweep failed', e && e.message); }
  if (!process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY) try { closeDue(config); } catch (e) { console.error('plan limit check failed', e && e.message); }
  if (!process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY) try {
    const now = Date.now();
    // Done tasks are read here, not taken from the state build: the first sweep after a restart runs before any state exists.
    const doneTaskIds = new Set((await readMarkdownDir(path.join(BACKLOG_DIR, 'tasks'))).filter((t) => t.id && t.status === 'Done').map((t) => keyOf(t.id)));
    announceStalls({ file: path.join(STATE_DIR, 'agents.json'), post: postFeedEntry, now, awakeSince: wokeAt,
      skip: (agent) => finishedAgentIds.has(agent.id) || (tasksOf(agent).length > 0 && tasksOf(agent).every((id) => doneTaskIds.has(keyOf(id)))) || !!endReasonOf(agent, beatOf(STATE_DIR, agent), now, awakeSince) || !!handedBackOf(agent).handedBack,
      describe: ({ id, stall, agent }) => i18n.translate(config.language, 'server.stall.notice', { id, ref: agent.task || '', min: stall.quietMin }) });
  } catch (e) { console.error('stall notice failed', e && e.message); }
};
// The janitor's runs from the server (lib/janitor-runs.js). Never for a replay or a reader: they show what others do.
const janitorRuns = !process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY && !reader.isReader && process.env.AGENTDESK_JANITOR_AUTO !== 'off'
  ? createJanitorRuns({ config, stateDir: STATE_DIR, onChange: () => rebuild() }) : null;
const runAgentsArchive = () => {
  try { archiveAgents(); ({ rows: archivedAgentsCount, agents: archivedAgentRows } = archivedCounts()); } catch (e) { console.error('agents archive failed', e && e.message); }
};
// Token usage per model (lib/usage.js): the plugin's hooks write usage.json, the snapshot reads it. A replay instance (MONITOR_STATE_DIR)
// shows what its folder holds and writes nothing.
const beginUsage = () => {
  if (!config.usage.enabled || process.env.MONITOR_STATE_DIR || process.env.MONITOR_REPLAY) return;
  try { startUsage(config); } catch (e) { console.error('usage start failed', e && e.message); }
};
// Prices for the cost estimate: the built-in list prices, then the project's price file, then its "pricing" (lib/prices.js).
// The file is read again only when it changes.
let pricesCache = { mtimeMs: -1, prices: resolvePrices({ pricing: config.pricing }) };
const usagePrices = () => {
  if (config.pricing === false || !config.usage.pricesFile) return pricesCache.prices;
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(config.usage.pricesFile).mtimeMs; } catch { /* no file: the other sources still apply */ }
  if (mtimeMs !== pricesCache.mtimeMs) pricesCache = { mtimeMs, prices: resolvePrices({ pricing: config.pricing, filePrices: mtimeMs ? readPrices(config.usage.pricesFile) : null }) };
  return pricesCache.prices;
};
const readUsage = () => {
  if (!config.usage.enabled) return null;
  try {
    const index = usageIndexOf(readJson(path.join(STATE_DIR, USAGE_FILE)));
    const tooOld = tooOldForTokens(STATE_DIR, index.countedBy);
    return { ...summarizeUsage(index, { prices: usagePrices() }), ...(tooOld ? { tooOld } : {}) };
  }
  catch (e) { console.error('usage summary failed', e && e.message); return null; }
};
// The rest of the housekeeping (lib/archive-state.js, lib/requests.js): closed requests, old gate records, closed cards, old gate logs.
// Old things are moved to the archive folder or compressed. Only the sched-* files of older versions are deleted, 30 days after
// their last change (removeOldFiles). A replay instance (MONITOR_STATE_DIR) archives nothing.
const runStateArchive = () => {
  if (process.env.MONITOR_STATE_DIR || process.env.MONITOR_REPLAY) return;
  const step = (name, work) => { try { const n = work(); if (n) console.log(`archive: ${name} ${n}`); } catch (e) { console.error(`archive ${name} failed`, e && e.message); } };
  step('handed-over steps closed', () => closeHandledSteps(STATE_DIR)); // before their clicks leave the file
  const isOpenDecision = (id) => { const facts = decisionFacts(BACKLOG_DIR, id); return Boolean(facts) && !isClosedStatus(facts.status); };
  step('closed requests', () => {
    const { archived } = archiveClosedRequests(REQUESTS_FILE, config.archiveDir, Date.now(), { isOpenDecision });
    // the ids of the archived lines leave the issued ledger too (a click is added to it and to the file in one synchronous step)
    // the ids are pruned only from a file that could be read: an empty answer from a failed open would forget every open click
    let readable = true; try { fs.accessSync(REQUESTS_FILE, fs.constants.R_OK); } catch { readable = false; }
    if (archived && readable && pruneIssued(issuedRequests, readJsonl(REQUESTS_FILE, (r) => (r && typeof r === 'object' && typeof r.id === 'string' ? r : null)))) persistIssued();
    return archived;
  });
  // when a closed decision's file was last written: its closing, for the age of its explanation
  const decisionChangedAt = () => {
    const files = decisionFiles(DECISION_DIR);
    return (id) => { try { return fs.statSync(path.join(DECISION_DIR, files.get(String(id).toLowerCase()))).mtimeMs; } catch { return NaN; } };
  };
  step('closed user actions', () => archiveDoneUserActions(STATE_DIR, config.archiveDir));
  step('unused scheduler files deleted', () => removeOldFiles(STATE_DIR).length);
  step('old gate logs compressed', () => compressOldLogs(STATE_DIR, { root: config.root }));
  // explanations of cards finished more than 60 days ago move to archive/details-pruned.jsonl; open cards' entries never move
  // a card reopened after its explanation moved comes back first, so the prune below never takes an open card's entry again
  if (snapshot) step('reopened card details', () => restoreDetails(DETAILS_FILE, path.join(config.archiveDir, 'details-pruned.jsonl'), openCards(snapshot.state)).length);
  if (snapshot) step('old card details', () => pruneDetails(DETAILS_FILE, path.join(config.archiveDir, 'details-pruned.jsonl'), finishedCards(snapshot.state, decisionChangedAt())).length);
  // gate records: only once the task list is known, so a record the page still shows is never moved
  if (snapshot) step('old gate records', () => archiveOldChecks(STATE_DIR, config.archiveDir, new Set(['MAIN', ...snapshot.state.tasks.map((t) => t.id)])));
};

// Ids of working agents whose task is already Done or merged (collectState works it out); a stall notice would be noise for them.
const finishedAgentIds = new Set();
// A task file whose id is written in lowercase (task-12) is TASK-12 everywhere else (agents, gates, merges, clicks): one spelling.
const canonicalTaskId = (id) => { const upper = String(id).toUpperCase(); return /^TASK-\d+(?:\.\d+)*$/.test(upper) ? upper : String(id); };
// The tasks of the project's own checkout, each with what the worktrees' branches changed in it (lib/task-copies.js has the rule).
const taskBases = createTaskBases({ run: (args, options) => gitRun(PROJECT, args, options), tasksPath: path.join(BACKLOG_RELATIVE, 'tasks').split(path.sep).join('/'), read: internRow });
const COMPLETED_DIR = path.join(BACKLOG_DIR, 'completed');
const markdownNames = async (dir) => { try { return (await fs.promises.readdir(dir)).filter((name) => name.endsWith('.md')); } catch { return []; } };
// The file of a task among file names; the id inside the file is read by the caller.
const filesOfTasks = (names) => { const files = new Map(); for (const name of names) if (taskIdOfFile(name)) files.set(taskIdOfFile(name), name); return files; };
const ROW_ONLY = new Set(['id', 'created_date', 'updated_date', 'acDone', 'acTotal']);
const docOfRow = (row) => ({
  created: row.created_date, updated: row.updated_date, notes: '',
  fields: Object.fromEntries(Object.entries(row).filter(([name]) => !ROW_ONLY.has(name))),
  lists: { items: rowDetails.get(row)?.items || [] },
});
const rowOfDoc = (id, doc) => ({ ...doc.fields, id, ...(doc.created ? { created_date: doc.created } : {}), ...(doc.updated ? { updated_date: doc.updated } : {}), ...countItems(doc.lists.items) });
const stampOf = (row) => timeOf(row.updated_date) || timeOf(row.created_date) || 0;
// One row per task of a folder: two files of one id (a merge can leave both) count as the one written last.
const rowsById = (rows) => {
  const byId = new Map();
  for (const row of rows) if (row.id) { const id = canonicalTaskId(row.id); if (!byId.has(id) || stampOf(row) > stampOf(byId.get(id))) byId.set(id, row); }
  return byId;
};
const readTasks = async (worktrees) => {
  const [main, ...linked] = worktrees;
  const taskDirs = worktrees.map(tasksDirOf);
  const [mainRows, ...linkedRows] = await mapLimit(worktrees, 4, (wt, i) => readMarkdownDir(taskDirs[i], wt === main ? 0 : copiesAgeOf(wt)), []);
  linkedCheckouts = linked;
  // Forget the cached rows of worktrees that are gone.
  const liveDirs = new Set(taskDirs);
  for (const cache of [mdDirCache, unreadBacklog]) for (const dir of cache.keys()) if (dir.endsWith(path.join(BACKLOG_RELATIVE, 'tasks')) && !liveDirs.has(dir)) cache.delete(dir);

  // Put away in main and listed read-only: the archive, and completed/, where Backlog.md 2 archives a finished task (version 1 used the archive).
  const archived = rowsById(await readMarkdownDir(path.join(BACKLOG_DIR, 'archive', 'tasks')));
  const completed = rowsById(await readMarkdownDir(COMPLETED_DIR));
  const own = rowsById(mainRows);
  const copies = new Map(); // TASK id -> the worktrees' files that are not main's, letter for letter
  linked.forEach((wt, i) => {
    for (const [id, row] of rowsById(linkedRows[i] || [])) if (own.get(id) !== row) copies.set(id, [...(copies.get(id) || []), { row, wt }]);
  });
  const away = new Map([...archived, ...completed]); // in both folders: completed/ counts, as in readTaskDetails

  // Only a file the branch itself changed can say anything; git is asked about the others' commits once.
  const files = await taskBases.filesAt(main.head, [...copies.values()].flat().map(({ wt }) => wt.head), { forget: true });
  const blobsOf = (id, { wt }) => files.get(wt.head)?.get(id) || [];
  // (a task main has no readable file of keeps them all: removed there, or shown from the copy when main's file cannot be read)
  for (const [id, list] of copies) if (own.has(id)) copies.set(id, list.filter((copy) => !blobsOf(id, copy).includes(rowDetails.get(copy.row)?.blob)));
  const olds = await taskBases.readBlobs([...copies].flatMap(([id, list]) => list.flatMap((copy) => blobsOf(id, copy).slice(0, 1))), { forget: true });

  const mainFiles = copies.size ? filesOfTasks(await markdownNames(taskDirs[0])) : new Map();
  const tasks = new Map();
  for (const id of new Set([...own.keys(), ...copies.keys()])) {
    const mine = own.get(id);
    const theirs = copies.get(id) || [];
    let row = mine;
    let branch = '';
    if (theirs.length || away.has(id)) {
      const settled = settleTask({
        main: mine ? docOfRow(mine) : null, away: away.has(id) ? docOfRow(away.get(id)) : null, mainUnread: !mine && mainFiles.has(id),
        copies: theirs.map((copy) => {
          const [blob] = blobsOf(id, copy);
          return { doc: docOfRow(copy.row), base: olds.has(blob) ? docOfRow(olds.get(blob)) : null, inBase: Boolean(blob), branch: copy.wt.branch };
        }),
      });
      if (!settled) continue;
      if (!mine || settled.branch) { row = rowOfDoc(id, settled.doc); branch = settled.branch; }
    }
    // branch: the checkout that says something of its own about the task, main's when none does
    tasks.set(id, { ...row, id, labels: row.labels || [], branch: branch || main.branch });
  }
  // a task that is still on the board is not listed here again; the two versions write dates differently, so times are compared, not text
  const archivedTasks = [...away].filter(([id]) => !tasks.has(id)).sort(([, a], [, b]) => stampOf(b) - stampOf(a))
    .map(([id, row]) => ({ id, title: row.title || '', status: String(row.status || ''), updated_date: row.updated_date || row.created_date || '', labels: row.labels || [] }));
  return { tasks, archivedTasks, ownStatus: new Map([...own].map(([id, row]) => [id, String(row.status || '')])) };
};
// agents.json's rows with each task named as the project stores it; the file itself is not changed.
const withStoredIds = (rows, storedId) => Object.fromEntries(Object.entries(rows || {}).map(([key, row]) => {
  if (!row || typeof row !== 'object') return [key, row];
  return [key, { ...row, ...(typeof row.task === 'string' && row.task ? { task: storedId(row.task) } : row.task ? { task: '' } : {}), ...(Array.isArray(row.alsoTasks) ? { alsoTasks: row.alsoTasks.map(storedId) } : {}) }];
}));
// The waits that still hold (lib/task-waits.js). A task that was put away counts as Done; a background job is no agent on its task.
const liveTaskWaits = async (waits, { tasks, archivedTasks, ownStatus, agents, storedId }) => {
  // gone only when every task folder was read and there are tasks at all
  const isAllRead = tasks.size > 0 && ![...unreadBacklog.keys()].some((dir) => path.basename(dir) !== 'decisions' && dir !== DRAFTS_DIR);
  // The page's own release list. Before git has answered it is empty, and a shorter list ends no wait.
  const tags = Object.values(waits).some((wait) => wait.on === 'release') ? (await branchRefs()).shipped.releases.map((release) => release.name) : null;
  const putAway = new Set(archivedTasks.map((task) => task.id));
  const { live, ended } = splitWaits(waits, {
    now: Date.now(), agents: Object.values(agents).filter((a) => a && typeof a === 'object' && !isJob(a)), tags,
    statusOf: (id) => tasks.get(storedId(id))?.status || (putAway.has(storedId(id)) ? 'Done' : ''), ownStatusOf: (id) => ownStatus.get(storedId(id)) || '',
    isGone: (id) => isAllRead && !tasks.has(storedId(id)) && !putAway.has(storedId(id)),
  });
  if (ended.length && SETTLE_ENABLED) try { forgetEnded(STATE_DIR, ended); } catch (e) { console.error('could not remove the ended waits', e && e.message); }
  return live;
};
// The open results of the last build with what was done on their tasks since, for the health list (lib/health.js undeliveredForHealth).
let healthUndelivered = [];
const collectState = async () => {
  const waits = waitsIn(readJson(path.join(STATE_DIR, TASK_WAITS_FILE))); // first: what is read after it is never older than a wait
  const worktrees = await listWorktrees();
  const [main] = worktrees;
  await branchRefs();

  const { tasks, archivedTasks, ownStatus } = await readTasks(worktrees);

  // The hook recorder writes a task id as the launch's description spells it: rows and waits are joined to the tasks by number.
  const storedIds = new Map([...archivedTasks.map((t) => t.id), ...tasks.keys()].filter(keyOf).map((id) => [keyOf(id), id]));
  const storedId = (ref) => storedIds.get(keyOf(ref)) || ref;
  const recordedRows = withStoredIds(readJson(path.join(STATE_DIR, 'agents.json')), storedId);
  janitorRuns?.see(recordedRows);
  const agents = liveView(recordedRows, { isDone: (id) => tasks.get(id)?.status === 'Done', isGone: (a) => isGoneAgent(a, Date.now(), recordedRows) });
  const waitsByStoredId = Object.fromEntries(Object.entries(await liveTaskWaits(waits, { tasks, archivedTasks, ownStatus, agents, storedId }))
    .map(([id, wait]) => [storedId(id), { ...wait, target: wait.target && storedId(wait.target) }]));
  for (const id of finishedAgentIds) if (!agents[id]) finishedAgentIds.delete(id); // archived: forget it
  const checks = gateResult.readChecks(readJson(path.join(STATE_DIR, 'checks.json')));
  const taskById = (id) => (id && tasks.get(String(id).toUpperCase())) || null; // a hand-written row may hold a number here
  // Worker rows carry only what the page shows of a task (the full row is in `tasks`).
  const slimTask = (t) => (t ? { id: t.id, title: t.title || '', status: t.status || '' } : null);
  const inProgressByBranch = new Map();
  for (const t of tasks.values()) if (t.status === 'In Progress' && !inProgressByBranch.has(t.branch)) inProgressByBranch.set(t.branch, t);

  const merges = claimMerges(await mainMerges(), tasks.values());
  const agentsByTask = new Map();
  for (const a of Object.values(agents)) {
    if (!a || typeof a !== 'object') continue;
    for (const id of tasksOf(a)) if (TASK_IN.test(id)) agentsByTask.set(id, [...(agentsByTask.get(id) || []), a]);
  }
  const branchFor = new Map(); // TASK-n (from the branch name) → branch
  for (const w of worktrees) {
    const m = w.branch.match(/^(?:task\/)?(TASK-\d+(?:\.\d+)*)$/i);
    if (m) branchFor.set(m[1].toUpperCase(), w.branch);
  }

  // Held backlog id per worktree branch, computed once (async) up front.
  const heldByBranch = new Map();
  await mapLimit(worktrees, 4, async (w) => { heldByBranch.set(w.branch, await branchHeldId(w.branch)); });
  const heldOf = (branch) => heldByBranch.get(branch) || '';
  const mergedAt = new Map(merges.filter((m) => m.tip && !m.undone).map((m) => [m.tip, m.date]));
  // the merge date of the branch a working agent's task is named after, worked out up front like the held ids
  const mergeDateOf = new Map();
  for (const a of Object.values(agents)) {
    const taskId = String(a?.task || '').toUpperCase();
    if (a?.status !== 'working' || !TASK_IN.test(taskId) || mergeDateOf.has(taskId)) continue;
    const branch = taskBranchNames(taskId).find((name) => refsCache.tips.has(name));
    const tip = refsCache.tips.get(branch);
    if (mergedAt.has(tip) && !(await branchPutOnTip(branch, tip))) mergeDateOf.set(taskId, mergedAt.get(tip));
  }

  // Agents recorded by the coordinator (planner / executor / reviewer).
  const recorded = Object.values(agents).filter((a) => a && typeof a === 'object' && /^[\w.-]{1,64}$/.test(a.id || '')).map((a) => {
    const taskId = String(a.task || '').toUpperCase();
    const taskRow = taskById(a.task);
    // Display-only: a "working" agent whose task is Done, or whose task branch was merged into main, has finished (agents.json is untouched).
    // Not a deploy record: a deploy always runs after its task's merge (such a row showed "done" the moment it started). Nor an agent
    // that started after the merge: that is new work which only names the task.
    // The same holds for one that started after the Done task's last change; with no readable date it counts as finished.
    const startedAfterDone = timeMs(a.startedAt) > timeOf(taskRow?.updated_date);
    const mergeDate = mergeDateOf.get(taskId);
    const startedAfterMerge = !!mergeDate && timeMs(a.startedAt) > Date.parse(mergeDate);
    const taskFinished = a.status === 'working' && TASK_IN.test(taskId) && !/^deploy-/.test(a.id) && a.role !== 'deploy'
      && ((taskRow?.status === 'Done' && !startedAfterDone) || (mergeDate !== undefined && !startedAfterMerge && !stillWorksAfterMerge(a) && !alsoTasksOf(a).some((id) => tasks.has(id) && tasks.get(id).status !== 'Done')));
    const unconfirmed = !taskFinished && isUnconfirmed(a, PROCESS_STARTED_MS);
    const silent = !taskFinished && isGoneAgent(a, Date.now(), agents);
    if (taskFinished) finishedAgentIds.add(a.id); else finishedAgentIds.delete(a.id);
    // The agent's own id wins; when its branch task/<id> really holds another backlog task, the title would be wrong, so show only the id.
    const held = TASK_IN.test(taskId) && branchFor.has(taskId) ? heldOf(branchFor.get(taskId)) : '';
    const mismatch = !!held && held !== taskId;
    return {
      name: a.id,
      role: a.role,
      model: a.model || '',
      ...(isJob(a) ? { kind: 'job' } : {}),
      ...creditStep(a),
      ...creditReasonOf(a),
      ...(jobHost(a, config.remoteHosts) ? { host: jobHost(a, config.remoteHosts) } : {}),
      startedAt: a.startedAt || '',
      status: taskFinished ? 'done' : silent ? 'silent' : a.status,
      note: a.note || '',
      ...(unconfirmed ? { unconfirmed: true } : {}),
      ...(!taskFinished ? handedBackOf(a) : {}),
      ...(!taskFinished && !unconfirmed && !handedBackOf(a).handedBack && stallOf(a) ? { stall: stallOf(a) } : {}),
      ...(!taskFinished ? permissionOf(a) : {}),
      ...unknownResult(a),
      ...reportedProgress(a),
      ...(a.verdict ? { verdict: a.verdict } : {}),
      ...(onlyMergedMain(a) ? { mainMergeOnly: true } : {}),
      // the coordinator said its task waits on nothing: the scheduler then leaves the backlog dependencies aside
      ...(saysNone(a.waitingOn) ? { waitsOnNothing: true } : {}),
      changed: null,
      lastActivity: lastActivityMs(a) ? new Date(lastActivityMs(a)).toISOString() : '',
      active: a.status === 'working' && !silent && !taskFinished,
      ...(taskFinished ? { autoFinished: true } : {}),
      task: mismatch ? null : slimTask(taskById(a.task)),
      taskId: a.task || '',
      ...(alsoTasksOf(a).length ? { alsoTasks: alsoTasksOf(a) } : {}),
      ...(a.parentAgentId ? { parentAgentId: a.parentAgentId } : {}),
      ...(a.sideOf ? { sideOf: a.sideOf } : {}),
      ...(mismatch ? { branchHolds: held } : {}),
    };
  });

  // A worktree belongs to a recorded agent when the agent's task id or name matches the worktree's task numbers
  // (from the branch or folder name, and the backlog id the branch really holds).
  const nameIds = (w) => {
    const ids = new Set();
    for (const s of [w.branch, path.basename(w.path || '')]) { const m = String(s).match(TASK_IN); if (m) ids.add(m[0].toUpperCase()); }
    return ids;
  };
  const worktreeIds = (w) => {
    const ids = nameIds(w);
    const held = heldOf(w.branch);
    if (held) ids.add(held);
    const branchTask = inProgressByBranch.get(w.branch);
    if (branchTask && w.branch !== main.branch) ids.add(String(branchTask.id).toUpperCase());
    // The front matter of a task file can say anything as its id; only a real one is compared with the agents.
    return new Set([...ids].filter((id) => /^TASK-\d+(?:\.\d+)*$/.test(id)));
  };
  // The worktrees an agent's brief named (kept by the hook recorder as folder names). A worktree whose name holds no task
  // id ("changelog") can only be tied to its agent this way.
  const briefWorktrees = new Map(Object.values(agents).filter((a) => a && Array.isArray(a.worktrees)).map((a) => [a.id, a.worktrees]));
  const briefedInto = (folder) => recorded.filter((a) => (briefWorktrees.get(a.name) || []).includes(folder));
  const agentMatches = (agent, ids) => [...ids].some((id) => worksOn({ task: agent.taskId, alsoTasks: agent.alsoTasks }, id) || namesTask(agent.name, id));

  // Worktrees not covered by a recorded agent are shown as executors; covered ones fold into the agent row.
  // worktrees/deploy is the gate + deploy checkout, not an agent; keep it out of the workers list.
  const fromWorktrees = [];
  // Activity comes from the background sweep (sweepWorktrees); a worktree it has not reached yet has no row for a moment.
  wtTracked = worktrees.filter((w) => w !== main && !agents[w.branch] && !config.permanentWorktrees.includes(path.basename(w.path || '')));
  const trackedPaths = new Set(wtTracked.map((w) => w.path));
  for (const p of wtInfoCache.keys()) if (!trackedPaths.has(p)) wtInfoCache.delete(p);
  const wtInfo = new Map(wtTracked.map((w) => [w, wtInfoCache.get(w.path)]).filter(([, info]) => info));
  for (const w of worktrees) {
    try {
      const info = wtInfo.get(w);
      if (!info) continue;
      const ids = worktreeIds(w);
      const briefed = briefedInto(path.basename(w.path || ''));
      if (ids.size || briefed.length) {
        // Agents named after the branch/folder win over ones matched only through the backlog id the branch holds; an agent
        // whose brief merely named the folder comes last (a brief can mention a worktree it does not work in).
        const byName = recorded.filter((a) => agentMatches(a, nameIds(w)));
        const byId = byName.length ? byName : recorded.filter((a) => agentMatches(a, ids));
        const owners = (byId.length ? byId : briefed).sort((a, b) => Number(b.active) - Number(a.active) || Number(Boolean(a.sideOf)) - Number(Boolean(b.sideOf)) || (b.lastActivity || '').localeCompare(a.lastActivity || ''));
        if (owners.length) {
          const live = owners.find((a) => a.active);
          const wtActive = Date.now() - info.mtime < ACTIVE_WINDOW_MS;
          // Fresh edits in a worktree nobody is recorded as working on stay visible as their own row.
          if (live || !wtActive) {
            const owner = live || owners[0];
            owner.changed = (owner.changed || 0) + info.changed;
            owner.worktrees = [...(owner.worktrees || []), w.branch === 'detached' ? path.basename(w.path) : w.branch];
            continue;
          }
        }
      }
      const lastActivity = info.mtime;
      const active = Date.now() - lastActivity < ACTIVE_WINDOW_MS;
      const held = heldOf(w.branch);
      const task = slimTask(inProgressByBranch.get(w.branch) || (held && tasks.get(held)) || null);
      // A worktree whose branch is already merged into main has nothing left to do there.
      const merged = !active && w.branch !== 'detached' && isBranchMerged(w.branch);
      fromWorktrees.push({
        name: w.branch === 'detached' ? path.basename(w.path || '') || 'detached' : w.branch,
        fromWorktree: true,
        role: 'executor',
        status: active ? 'working' : merged ? 'merged' : 'idle',
        note: '',
        changed: info.changed,
        lastActivity: lastActivity ? new Date(lastActivity).toISOString() : '',
        active,
        task,
        taskId: task ? task.id : '',
      });
    } catch { /* one bad worktree must not break the snapshot */ }
  }

  // Finished agents move to the archive after a while; nothing is deleted.
  const isArchived = (w) => w.status === 'merged' || (['done', 'stopped', 'failed'].includes(w.status)
    && Date.now() - new Date(w.lastActivity || 0) > ARCHIVE_AFTER_MS);
  const byRecent = (a, b) => Number(b.active) - Number(a.active) || (b.lastActivity || '').localeCompare(a.lastActivity || '');
  const all = [...recorded, ...fromWorktrees];
  const workers = all.filter((w) => !isArchived(w)).sort(byRecent);
  const archivedWorkers = all.filter(isArchived).sort(byRecent);

  const deferredDecisionIds = deferredDecisions();
  closeFinishedClicks(tasks, merges);
  // A decision the owner answered from the page is closed even while its file still says otherwise (the write is retried).
  const decideClicks = latestClicks('decide');
  const isSpentClick = spentClickCheck();
  const decisions = (await readMarkdownDir(path.join(BACKLOG_DIR, 'decisions'))).map((row) => (row.id ? { ...row, id: decisionIdOf(row.id) } : row)).map((d) => {
    const click = decideClicks.get(d.id);
    if (click && isClosedStatus(d.status)) noteApplied(click);
    else if (click && d.status) noteReopened(click); // no status read: the file may be half written
    const unsettled = !isClosedStatus(d.status) && !(click && isSpentClick(click)) && isAnswered(click) && ['accepted', 'rejected'].includes(click.choice);
    if (unsettled && canSettle(click)) settleCard(click);
    const options = decisionOptionLabels(d.id);
    const about = decisionAbout(d.id);
    return { ...(about ? { about } : {}), id: d.id, title: d.title, status: d.status || '', date: d.date || d.created_date || '', open: !isClosedStatus(d.status) && !unsettled, ...(unsettled ? { answer: click.choice } : {}), deferred: deferredDecisionIds.has(d.id), ...(options.length ? { options, ...decisionOptionKinds(d.id, options) } : {}), ...(options.length >= 2 && isCombinable(d.id) ? { combinable: true } : {}), ...picturesOf(d.id) };
  });
  // A task sent to the decisions list whose label is still missing: only while its request is open (a closed one may be old
  // history, and the label can have been removed on purpose since).
  for (const [target, click] of latestClicks('to_decision')) {
    const task = tasks.get(target);
    if (task && task.status === 'To Do' && isFreshOpenRequest(click) && !(task.labels || []).includes(NEEDS_DECISION) && canSettle(click)) settleCard(click);
  }

  const deploy = await readDeploy(tasks);
  const usage = readUsage();
  const today = await readToday({ agents, checks, tasks, decisions, usage, decideClicks });
  const wholeProject = readProjectTotals({ agents, decisions, usage });
  const deferredTaskIds = deferredTasks();
  const deferredUserActionIds = deferredUserActions();

  // What waits on the owner's click, worked out here too (state.ownerWaiting): that click settles a card at once, whatever the coordinator does.
  const newestRequest = new Map();
  const isSpentNow = spentClickCheck(); // again: clicks can have come in since the decisions were read
  const cardRequests = readRequests().filter((r) => r.type !== NOTE_TYPE && !isSettingType(r.type) && !isCreditChange(r.type) && !isSpentNow(r));
  for (const r of cardRequests) if (!newestRequest.has(r.target)) newestRequest.set(r.target, r);
  const staleAfterMs = config.requests.staleAfterHours * 3600 * 1000;
  // decisions that wait on the coordinator after the owner's note (lib/owner-wait.js)
  const newestNote = new Map();
  for (const r of readRequests()) if (r.type === NOTE_TYPE && !newestNote.has(r.target)) newestNote.set(r.target, r);
  for (const d of decisions) {
    const note = newestNote.get(d.id);
    if (note && isOfThisDecision(note, d) && isWithCoordinator({ decision: d, note, clickedAt: newestRequest.get(d.id)?.createdAt, fp: cardFingerprint('decision', d), staleAfterMs })) d.withCoordinator = true;
  }
  const archivedTaskIds = new Set(archivedTasks.map((t) => String(t.id).toUpperCase()));
  // a card about a task that is Done or archived is flagged (a hint for the coordinator); it still shows and counts, Done comes before merge, deploy and the live check
  const taskFinished = (a) => !!a.task && (tasks.get(a.task)?.status === 'Done' || (!tasks.has(a.task) && archivedTaskIds.has(a.task)));
  const userActionList = readUserActions().filter((a) => a.status === 'open').map((a) => ({ ...a, deferred: deferredUserActionIds.has(a.id), ownerSettled: settledByOwner(newestRequest.get(a.id), { staleAfterMs }), ...(taskFinished(a) ? { taskDone: true } : {}), ...picturesOf(a.id) })).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const liveTaskIds = new Set(workers.filter((w) => w.active && w.role === 'executor' && w.taskId).flatMap((w) => tasksOf({ task: w.taskId, alsoTasks: w.alsoTasks })));
  // To Do / In Progress tasks whose merge is already on main: the page warns that the backlog status was not updated.
  const mergedOpen = mergedButOpen([...tasks.values()], merges);
  // Tasks the recorder moved to In Progress (lib/task-status-events.js): a status set by hand since then, or a build finished and not handed over.
  const statusNotes = config.statusFromEvents === false ? new Map()
    : statusNotesOf(readJson(path.join(STATE_DIR, TASK_STATUS_LEDGER)), (id) => tasks.get(id)?.status || '', (id) => agentsByTask.get(id) || [], (id) => tasks.get(id)?.created_date || '');
  // an idea the owner sent to the decisions list is off the list while the decision card made from it is open (lib/idea-decision.js)
  const ideasHeld = ideaDecisions({ decisions, details: readDetails(), requestsByTarget: newestRequest, staleAfterMs });
  const suggestionList = notYetStarted(readSuggestions(), [...tasks.values()]).map((sg) => {
    const inDecision = inDecisionOf(sg, ideasHeld);
    return { ...sg, deferred: ideasBeingWritten.get(sg.id) ?? sg.deferred, ownerSettled: Boolean(inDecision) || suggestionSettled(sg, newestRequest.get(sg.id), { staleAfterMs }), ...(inDecision ? { inDecision } : {}) };
  });
  // The tasks a decision card already asks about (lib/owner-wait.js). The hand, «Remaining», «Ready now» and the page all read `asked`.
  // Not one the owner has started by a click: that click is the answer.
  const askedTasks = askedByDecision({ decisions, requestsByTarget: newestRequest, staleAfterMs });
  const askedOf = (t) => (settledByOwner(newestRequest.get(t.id), { staleAfterMs }) ? '' : askedTasks.get(String(t.id).toUpperCase()) || '');
  const waitingOnOwner = ownerWaiting({ tasks: [...tasks.values()].map((t) => ({ ...t, deferred: deferredTaskIds.has(t.id), asked: askedOf(t) })), decisions, userActions: userActionList, suggestions: suggestionList, liveTaskIds, requestsByTarget: newestRequest, staleAfterMs });
  const batchNow = liveBatchRun(); // one look for the rows and for «Remaining»
  const { unclosed, ...pipeline } = await buildPipeline({ tasks, agents, checks, merges, deploy, worktrees, mergedOpen, taskWaits: waitsByStoredId, ...batchNow });
  // «Remaining» on the Work tab (lib/remaining.js): every open task with why it waits and on whom.
  const saidByTask = new Map([...agentsByTask].map(([id, taskAgents]) => [id, saidWaitOf(taskAgents)]));
  // how the last run of any kind on a task ended. The archived rows too: a run of last week still means the task was begun.
  const lastRunByTask = lastRunsOf([...Object.values(agents), ...Object.values(withStoredIds(archivedRows(), storedId))]);
  // a failed gate that no build or review came after: a task never moved from To Do has no row to show it on
  const gateOf = (id) => {
    const check = checks[id], last = buildsAndReviews(agentsByTask.get(id) || [])[0];
    return check && timeMs(check.finishedAt) >= timeMs(last && last.updatedAt) ? check.result || '' : '';
  };
  // as on a pipeline row: no wait on a backlog dependency past the gate, or after a run that was stopped
  const ownWorkDone = (id) => !!gateOf(id) || (stageRuns(agentsByTask.get(id) || [])[0] || {}).status === 'stopped';
  const branchOfTask = (t) => { const id = String(t.id).toUpperCase(); return taskBranchOf({ id, names: taskBranchNames(id), task: t, tips: refsCache.tips, agents: agentsByTask.get(id) || [], worktrees, mainBranch: MAIN_BRANCH }); };
  const creditResults = awaitingReview(credit.beside().left, workers);
  pipeline.rows = creditRows({ rows: pipeline.rows, results: credit.results((id) => tasks.get(id)?.status === 'Done'), tasks, waiting: creditResults }).sort(byUrgency);
  const isFreeAgain = (row) => Boolean(row.credit) && row.state === 'done'; // its result was dropped: the task is on «Remaining» too
  // The recorded waits «Remaining» says, by the pipeline row's rule (lib/gate-members.js isOutdatedWait): one set before the task's latest
  // step, or for a review it is past, is left out. A task in a running gate is a row of «Live operations», not here. A wait for the
  // checks says «waits for the merge» only while a gate or batch holds or queues the task (lib/gate-members.js holdsForMerge), else its reason.
  const gateLive = (c) => isGateAlive(c, new Set((machineCache && machineCache.gateIds) || []), Date.now());
  const autoGateWhy = (() => { try { return autoGateRun ? String(autoGateRun.status().why || '') : ''; } catch { return ''; } })(); // not made yet at the first build
  const holdInput = {
    checks, gateRunning: gateLive, facts: lastHoldFacts,
    members: gateMembers({ checks, gateRunning: gateLive, ...batchNow, isMerged: (id) => mergedOpen.has(id) || tasks.get(id)?.status === 'Done' }),
    autoGateOn: (() => { try { return readSwitch(CONFIG_FILE, 'autoGate', false).enabled; } catch { return false; } })(),
    triedAlready: (id) => autoGateWhy.startsWith('tried already:') && (autoGateWhy.match(/TASK-\d+(?:\.\d+)*/gi) || []).some((one) => one.toUpperCase() === id),
  };
  const idleStepOf = (id) => {
    const result = gateOf(id);
    if (result) return { step: result === 'passed' ? 3 : 2, at: timeMs(checks[id].finishedAt) };
    const stage = stageFromRuns((agentsByTask.get(id) || []).filter((a) => !isDeployAgent(a)));
    return stage ? { step: stage.step, at: timeMs(stage.since) } : { step: 0, at: 0 };
  };
  const remainingWaits = new Map();
  for (const [stored, wait] of Object.entries(waitsByStoredId)) {
    const id = String(stored).toUpperCase();
    const { step, at } = idleStepOf(id);
    if (isOutdatedWait(wait, { stepAt: at, step })) continue;
    remainingWaits.set(keyOf(id) || id, { on: wait.on, target: wait.target || null, why: wait.why || '', until: wait.until || null, ...(wait.on === 'checks' && holdsForMerge(id, holdInput) ? { held: true } : {}) });
  }
  const remaining = remainingTasks({ taskWaits: remainingWaits, putAway: archivedTasks, creditResults, shownTaskIds: drawnTaskIds(workers, pipeline.rows), saidByTask, lastRunByTask, tasks: [...tasks.values()].map((t) => ({ ...t, deferred: deferredTaskIds.has(t.id), asked: askedOf(t), mergedUnclosed: unclosed.has(String(t.id).toUpperCase()), checkFailed: gateOf(String(t.id).toUpperCase()) === 'failed', ownWorkDone: ownWorkDone(String(t.id).toUpperCase()), ownBranch: refsCache.tips.has(branchOfTask(t)) })), decisions, userActions: userActionList, liveTaskIds, pipelineRows: pipeline.rows.filter((row) => !isFreeAgain(row)), requestsByTarget: newestRequest, staleAfterMs });
  if (config.readyReminder.enabled) { // no «ready, not started» while nothing could start it
    const { paused, parallel, agents: limit } = workSettings();
    remaining.rows = withReadySince(remaining.rows, readyLedger(STATE_DIR), paused || countAgents(workers) >= (parallel ? limit : 1));
  }

  const startWaits = startWaitsOf({ tasks, saidByTask, taskWaits: waitsByStoredId });

  // A click names its card by id; an answered card leaves the lists at once, so its title goes with the click.
  const answeredActions = new Map(readUserActions().map((a) => [a.id, a]));
  const cardWords = (id) => {
    const action = answeredActions.get(id);
    const card = action || tasks.get(id) || decisions.find((d) => d.id === id) || archivedTasks.find((t) => t.id === id);
    return card && card.title ? { title: String(card.title), ...(action && action.isQuestion ? { isQuestion: true } : {}) } : {};
  };
  const newerPlugin = newerPluginVersion(STATE_DIR, ABOUT.version);
  const elsewhere = otherBacklog(config);
  // tasks whose newest agent handed back a result that has not reached the owner (lib/result-delivery.js); the feed and cards are read only when one is open
  // (keyed by lib/task-id.js keyOf on both sides: TASK-003 and TASK-3 are one task; a Done or archived task is not marked)
  const closedKeys = new Set([...[...tasks.values()].filter((t) => t.status === 'Done'), ...archivedTasks].map((t) => keyOf(t.id)).filter(Boolean));
  const undelivered = config.resultGuard?.enabled === false ? new Map()
    : new Map([...undeliveredByTask(recordedRows, (sinceMs) => resultSourcesOf({ backlogDir: BACKLOG_DIR, stateDir: STATE_DIR }, sinceMs), (id) => closedKeys.has(keyOf(id)))].map(([id, open]) => [keyOf(id), open]));
  if (health) healthUndelivered = require('./lib/health').undeliveredForHealth({ undelivered, tasks: [...tasks.values()], rows: recordedRows, waits: waitsByStoredId });
  return {
    ownerWaiting: waitingOnOwner,
    project: config.name,
    takeoverPending: isTakeoverPending({ stateDir: STATE_DIR }), // the page says that the work from before the setup is not recorded
    machine: machineCache || (machineCache = await readMachineLoad(), machineAt = Date.now(), machineCache),
    // deployState: 'pending' (merged, not live yet) | 'deployed' | '' (not merged, or no code merge to track).
    // branch: the task's own branch (lib/task-refs.js), '' when none is known; checkout: the checkout its file was read from
    // (before 0.2.1 `branch` was that checkout, so a merged task showed "main")
    tasks: [...tasks.values()].map((t) => ({ ...t, ownerSettled: settledByOwner(newestRequest.get(t.id), { staleAfterMs }), branch: branchOfTask(t), checkout: t.branch, deferred: deferredTaskIds.has(t.id), check: checks[t.id] || null, merged: t.status === 'Done' ? isMerged(t.id, merges) : false, deployState: deploy.states[t.id] || '', ...(mergedOpen.has(t.id) ? { mergedOnMain: mergedOpen.get(t.id) } : {}), ...(statusNotes.has(t.id) ? { statusNote: statusNotes.get(t.id) } : {}),...(askedOf(t) ? { asked: askedOf(t) } : {}), ...(startWaits.has(t.id) ? { startWait: startWaits.get(t.id) } : {}), ...(unclosed.has(t.id) ? { mergedUnclosed: true } : {}), ...(undelivered.has(keyOf(t.id)) ? { resultUndelivered: undelivered.get(keyOf(t.id)) } : {}) })),
    archivedTasks,
    taskWaits: waitsByStoredId, // TASK-n -> { on, target, why, at, until }
    deploy,
    releases: refsCache.shipped.releases, // version tags v* whose content is in main, newest first: [{ name, time }] (lib/shipped.js)
    // ownerSettled on each decision, task, step and suggestion: the owner's click settled it, worked out from every request (the page gets
    // only the newest closed ones in "requests", too few to tell)
    decisions: decisions.map((d) => ({ ...d, fp: cardFingerprint('decision', d), ownerSettled: settledByOwner(newestRequest.get(d.id), { staleAfterMs }) })),
    suggestions: suggestionList.map((sg) => ({ ...sg, fp: cardFingerprint('suggestion', sg) })),
    userActions: userActionList.map((a) => ({ ...a, fp: cardFingerprint('user_action', a) })),
    requests: visibleRequests(cardRequests).map((r) => ({ ...r, ...(r.writing ? { writing: ideasBeingWritten.has(r.target) } : {}), ...cardWords(r.target) })),
    notes: latestNotes({ requests: readRequests(), decisions, decideClicks: latestClicks('decide'), read: readStamps(STATE_DIR), applied: appliedClicks(STATE_DIR) }),
    staleRequestHours: config.requests.staleAfterHours,
    notifications: config.notifications,
    work: { ...workSettings(), running: countAgents(workers) },
    roleLine: roleLineOf({ ...config, roleLine: roleLineSwitch(), stateDir: STATE_DIR }),
    phase0: phase0Of({ ...config, stateDir: STATE_DIR }, await readMarkdownDir(path.join(BACKLOG_DIR, 'tasks'))),
    workers,
    timing: readTiming(agents),
    pipeline,
    remaining,
    archivedWorkers,
    archivedAgentsCount,
    usage,
    today,
    projectTotals: wholeProject, // the «Whole project» panel: { since, gatesSince, gatesPassed, gatesFailed, decisionsClosed, agents }
    // what ended since the owner's last message (lib/finished-since.js); null before the first one
    finished: finishedSince({ seen: readJson(path.join(STATE_DIR, SEEN_FILE)), agents, checks, deploy: readJson(DEPLOY_FILE) }),
    feed: readFeed(),
    feedTotal,
    // the janitor's runs from this server: { on, running, last: { at, result, trigger, reason }, lastOkAt, lastAgentEndedAt }
    janitorRuns: janitorRuns ? janitorRuns.status() : null,
    permissionWaits: rowlessWaits(agents),
    stateWarnings: [...stateWarnings(), ...(elsewhere ? [{ kind: 'backlogElsewhere', name: shownFolder(elsewhere), expected: shownFolder(BACKLOG_DIR) }] : [])],
    // errors of AgentDesk itself, its hooks' and its server's (TASK-692), cleaned for a public report (branch names and gate hosts too),
    // and the version and system the report names (lib/problem-report.js)
    problems: readOwnProblems({ root: config.root, stateDir: STATE_DIR, name: config.name, names: [...refsCache.tips.keys(), ...config.remoteHosts] }),
    // no backlog folder: the page says what tasks and decision cards need, instead of "No tasks left"
    backlogMissing: !require('fs').existsSync(BACKLOG_DIR),
    // newer: the plugin was updated after this server started, and a session has seen it (lib/server-version.js)
    about: { ...ABOUT, ...(newerPlugin ? { newer: newerPlugin } : {}) },
    generatedAt: new Date().toISOString(),
  };
};

// ---- Background snapshot: rebuilt only when a watched file/ref changes (debounced), plus a 30s safety rebuild. ----
// /api/state serves the latest snapshot instantly; machine load lives outside it and is merged in at serve time.
const SAFETY_REFRESH_MS = 30000;
const MACHINE_REFRESH_MS = LOOK_EVERY_MS;
const DEBOUNCE_MS = 300;
const DEBOUNCE_MAX_MS = 2000; // changes that never pause for DEBOUNCE_MS are read after this all the same
let snapshot = null; // { json: string, state, at: ms, machineAt: number, rev: string, backlogStamp: string }
let building = null;
let rebuildQueued = false;
// Why the state cannot be built, while that lasts ({ message, since, count }): shown in the 503 answer and on /api/whoami, so a
// server that can never build (started inside a sandbox: every git call fails with EPERM) says so instead of only logging it.
let buildFailure = null;
const buildFailureHint = () => (buildFailure && /EPERM|EACCES|not permitted/i.test(buildFailure.message) ? 'the server cannot run git/ps here; it was probably started inside a sandbox. Stop it, then start it outside the sandbox, and tell the user which command and why.' : '');
// Internet connection (lib/net-ping.js): merged into the state at serve time like the machine load; MONITOR_NET_FAKE fixes it on a replay instance.
const netProbe = config.net.enabled ? createNetProbe({ onError: (e) => console.error('net probe failed', e && e.message) }) : null;
const netFake = process.env.MONITOR_STATE_DIR && process.env.MONITOR_NET_FAKE ? fakeSnapshot(process.env.MONITOR_NET_FAKE) : null;
const currentNet = () => netFake || (netProbe && netProbe.snapshot()) || undefined;
// The health list (lib/health.js): merged into the state at serve time like the machine load, from its own 15-second look (runHealth). Only
// the server that writes has one: a replay, a test-state instance and a reader show none (and the credit host, a reader, loads none of it).
const HEALTH_EVERY_MS = 15 * 1000;
const health = !process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY && !reader.isReader ? require('./lib/health').createHealth({ stateDir: STATE_DIR, language: config.language, everyMs: HEALTH_EVERY_MS }) : null;
const healthOf = () => ({ items: health ? health.items() : [] });
// What the coordinator does now (lib/coordinator-now.js, TASK-702): merged at serve time like the machine load, so a tool call of the
// coordinator costs no rebuild. Read again only when a file of <state>/run/coordinator changed.
let coordCache = { key: null, value: null };
const coordKey = () => {
  try { const dir = coordinatorDir(STATE_DIR); return fs.readdirSync(dir).map((name) => { try { const st = fs.lstatSync(path.join(dir, name)); return `${name}:${st.size}:${st.mtimeMs}`; } catch { return name; } }).sort().join('|'); } catch { return ''; }
};
const coordNowOf = () => {
  const key = coordKey();
  if (key !== coordCache.key) {
    let value = null;
    try { value = key ? coordinatorNow({ stateDir: STATE_DIR, root: config.root }) : null; } catch (e) { console.error('coordinator line failed', e && e.message); }
    coordCache = { key, value };
  }
  return coordCache.value;
};
let workWatch = null; // lib/work-watch.js, made below with the scheduler; told after a rebuild that saw the files of the running work change
// Those files (not ready-tasks.json, which the work watch's own look at «Ready now» may rewrite), by their size and time.
const WORK_FILES = ['agents.json', 'checks.json', 'task-waits.json', 'auto-gate.json', 'role-line.json'];
let workFilesStamp = '';
const workFilesChanged = () => {
  const stamp = WORK_FILES.map((name) => { try { const stat = fs.statSync(path.join(STATE_DIR, name)); return `${stat.size}:${stat.mtimeMs}`; } catch { return '-'; } }).join(' ');
  const changed = stamp !== workFilesStamp;
  workFilesStamp = stamp;
  return changed;
};
let machineCache = null; // latest readMachineLoad() result, refreshed on its own timer
let machineAt = 0;
const rebuild = async () => {
  if (building) { rebuildQueued = true; return building; }
  building = (async () => {
    const t0 = Date.now();
    try {
      const backlogStamp = await statBacklogStamp(); // taken before the read: an edit made during the build shows as a change
      const state = await collectState();
      // rev: a fingerprint of everything except the fields that change on every build (machine load, timestamps).
      // The page sends the rev it has (?since=); when nothing changed it gets a ~200-byte answer instead of ~500KB.
      const { machine: _m, generatedAt: _g, ...core } = state;
      state.rev = crypto.createHash('sha1').update(JSON.stringify(core)).digest('hex').slice(0, 16);
      state.computeMs = Date.now() - t0;
      snapshot = { json: JSON.stringify(wireState(state)), state, at: Date.now(), machineAt, rev: state.rev, backlogStamp };
      buildFailure = null;
      if (workWatch && workFilesChanged()) workWatch.soon();
    } catch (e) {
      console.error('state build failed', e && e.message);
      buildFailure = { message: String((e && e.message) || e), since: buildFailure ? buildFailure.since : new Date().toISOString(), count: (buildFailure ? buildFailure.count : 0) + 1 };
    }
    finally { building = null; if (rebuildQueued) { rebuildQueued = false; setTimeout(rebuild, 200); } }
  })();
  return building;
};
// Serve the snapshot with the newest machine load merged in; re-stringify only when the load actually changed.
const currentJson = () => {
  if (!snapshot) return null;
  const net = currentNet();
  const netKey = JSON.stringify(net || null);
  const healthNow = healthOf();
  const healthKey = JSON.stringify(healthNow);
  const coordNow = coordNowOf();
  if ((machineCache && snapshot.machineAt !== machineAt) || snapshot.netKey !== netKey || snapshot.healthKey !== healthKey || snapshot.state.coordNow !== coordNow) {
    if (machineCache) snapshot.state.machine = machineCache;
    snapshot.state.net = net;
    snapshot.state.health = healthNow;
    snapshot.state.coordNow = coordNow;
    snapshot.json = JSON.stringify(wireState(snapshot.state));
    snapshot.machineAt = machineAt;
    snapshot.netKey = netKey;
    snapshot.healthKey = healthKey;
  }
  return snapshot.json;
};
const refreshMachine = async () => {
  try { machineCache = await readMachineLoad(); machineAt = Date.now(); } catch { /* keep the previous value */ }
};
// The main checkout's task and decision files, as one fingerprint of their names and stats. /api/state compares it with the
// snapshot's and rebuilds first when they differ, so the board answers from the files as they are now even when a file-watch
// event was lost (the watcher and the 30s safety rebuild stay; this only closes their gap). At most one stat pass a second.
const STAMP_DIRS = [path.join(BACKLOG_DIR, 'tasks'), path.join(BACKLOG_DIR, 'decisions'), DRAFTS_DIR]; // drafts too: a suggestion click is checked against fresh text
const STAMP_EVERY_MS = 1000;
let stampCache = { at: 0, value: null };
const statFingerprint = async (dir) => {
  let names;
  try { names = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.md')).sort(); } catch { return `${dir}:none`; }
  const stats = await mapLimit(names, 16, async (f) => {
    try { const st = await fs.promises.stat(path.join(dir, f)); return `${f}|${st.mtimeMs}|${st.ctimeMs}|${st.size}|${st.ino}`; } catch { return `${f}|gone`; }
  }, '');
  return `${dir}:${stats.join('/')}`;
};
const statBacklogStamp = () => Promise.all(STAMP_DIRS.map(statFingerprint)).then((parts) => crypto.createHash('sha1').update(parts.join('\n')).digest('hex'));
// Only /api/state's own checks are reused for a second. A rebuild stats afresh and keeps its stamp to itself: a rebuild that began
// just before an edit (a watched state file, a git ref) used to leave a stamp from before the edit in this cache, and the next
// /api/state, under a second later, took it, matched the old snapshot and served the old status (TASK-667, test/live-board.test.js).
const readBacklogStamp = (fresh = false) => {
  if (!fresh && stampCache.value && isRecent(stampCache.at, STAMP_EVERY_MS)) return stampCache.value;
  const value = statBacklogStamp();
  stampCache = { at: Date.now(), value };
  return value;
};
const backlogChangedSinceSnapshot = async (fresh = false) => !!snapshot && (await readBacklogStamp(fresh)) !== snapshot.backlogStamp;

// One failed tick (a git folder that could not be read for a moment) is logged; the next one still comes.
const scheduleSafety = () => repeatTick(async () => { ensureWatchers(); await rebuild(); }, SAFETY_REFRESH_MS, { onError: (e) => console.error('safety rebuild failed', e && e.message) });
let watchTimer = null;
let waitingSince = 0; // the first change no rebuild was started for yet
// One rebuild for a burst of changes: each change waits DEBOUNCE_MS for the next, and never past DEBOUNCE_MAX_MS from the first.
// Without that limit a file written again and again puts the rebuild off for good.
const kick = () => {
  waitingSince = waitingSince || Date.now();
  clearTimeout(watchTimer);
  watchTimer = setTimeout(() => { waitingSince = 0; rebuild(); }, Math.max(0, Math.min(DEBOUNCE_MS, waitingSince + DEBOUNCE_MAX_MS - Date.now())));
};

// fs.watch wrapper (lib/watch-tree.js for the recursive ones: Linux needs a watch per folder), one live watcher per key,
// closed and re-armed on error (never leaks handles); ensureWatchers() re-arms missing ones (e.g. a dir created later).
const gitDir = () => gitFolderOf(PROJECT, mainCheckoutOf); // asked each time: `git init` may come after the start
const STATE_RE = /(^|[\\/])(agents|checks|deploy|details|user-actions|usage|owner-seen|task-waits|ready-tasks|role-line|takeover|auto-gate|gate-tally)\.json$|(requests|feed|gate-ledger)\.jsonl$/;
const BACKLOG_RE = /\.md$/;
const GIT_ROOT_RE = /^(HEAD|packed-refs)$/;
const GIT_WT_RE = /(^|[\\/])HEAD$/;
const WATCH_SPECS = [
  { key: 'state', dir: STATE_DIR, recursive: false, re: STATE_RE }, // the state files sit directly in the folder; logs/ and reports/ below it are not watched
  { key: 'config', dir: path.dirname(CONFIG_FILE), recursive: false, re: new RegExp(`^${path.basename(CONFIG_FILE).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) },
  { key: 'backlog', dir: BACKLOG_DIR, recursive: true, re: BACKLOG_RE },
  // the waits for a permission (lib/permission-wait.js): made here, so the first one is seen at once and not at the next safety look
  { key: 'permission', dir: () => { const dir = waitDir(STATE_DIR); if (WRITES_ENABLED && fs.existsSync(STATE_DIR)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir; }, recursive: false, re: /./, before: () => { if (WRITES_ENABLED) refreshActivity({ stateDir: STATE_DIR }); } },
  { key: 'git-root', dir: gitDir, recursive: false, re: GIT_ROOT_RE }, // dir, not file: git replaces HEAD/packed-refs via rename
  { key: 'git-heads', dir: () => path.join(gitDir(), 'refs', 'heads'), recursive: true, re: /./ },
  { key: 'git-worktrees', dir: () => path.join(gitDir(), 'worktrees'), recursive: true, re: GIT_WT_RE },
];
const watchers = new Map();
const rearmTimers = new Map();
const closeWatcher = (key) => { const w = watchers.get(key); watchers.delete(key); try { w && w.close(); } catch {} };
const armWatcher = (spec) => {
  if (watchers.has(spec.key)) return;
  const onEvent = (_e, name) => {
    if (!spec.re.test(String(name || ''))) return;
    try { spec.before?.(); } catch (e) { console.error('agent activity sweep failed', e && e.message); }
    kick();
  };
  const onError = () => {
    closeWatcher(spec.key);
    if (rearmTimers.has(spec.key)) return;
    rearmTimers.set(spec.key, setTimeout(() => { rearmTimers.delete(spec.key); armWatcher(spec); kick(); }, 2000));
  };
  let w;
  try {
    const dir = typeof spec.dir === 'function' ? spec.dir() : spec.dir; // the git folder is looked for here, and that can fail too
    w = spec.recursive ? watchTree(dir, onEvent) : fs.watch(dir, onEvent);
  } catch { return; } // missing dir: ensureWatchers() retries on the safety tick
  w.on('error', onError);
  w.on('close', () => { if (watchers.get(spec.key) === w) watchers.delete(spec.key); });
  watchers.set(spec.key, w);
};
const ensureWatchers = () => WATCH_SPECS.forEach(armWatcher);
const stopAll = () => { watchers.forEach((_w, k) => closeWatcher(k)); rearmTimers.forEach((t) => clearTimeout(t)); };
// Nothing tells a reader of a change (it has no watchers), so it looks again when what it knows is a few seconds old.
const READER_AGE_MS = 3000;
const readAgain = async () => { await refreshMachine(); await rebuild(); };
const freshState = async () => { if (reader.isReader && !(snapshot && isRecent(snapshot.at, READER_AGE_MS))) await readAgain(); if (!snapshot) await rebuild(); currentJson(); return snapshot ? snapshot.state : collectState(); };
// A replay or test-state instance shows recorded state: it computes but never writes outside it.
const WRITES_ENABLED = !process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY && !reader.isReader;
// What the owner set on the page for starting work. A file that cannot be used is logged once, and the defaults hold.
let settingsProblem = '';
// "roleLine" is read as the file says it now; a file that cannot be read just then leaves the last answer.
let roleLineSwitched = config.roleLine;
const roleLineSwitch = () => {
  try { roleLineSwitched = readSwitch(CONFIG_FILE, 'roleLine'); } catch { /* half written: the next look reads it */ }
  return roleLineSwitched;
};
const workSettings = () => {
  const { problem = '', ...settings } = readWorkSettings(config.root);
  if (problem && problem !== settingsProblem) console.error(`the page's settings cannot be used (${problem}); the defaults hold`);
  settingsProblem = problem;
  return problem ? { ...settings, problem } : settings;
};
// The scheduler (lib/scheduler): the list «Ready now». It starts nothing; it answers GET /api/schedule (the page) and
// /api/schedule/next (the coordinator), and keeps one small log. A replay or test-state instance computes but never writes.
const isPlanReached = () => Boolean(planLimitFacts(readStateJsonOr(path.join(STATE_DIR, PLAN_LIMIT_FILE), null))?.now.some((limit) => limit.wholePlan));
const scheduler = createScheduler({
  stateDir: STATE_DIR, config: config.scheduler, gate: config.gate, deploy: config.deploy, mainBranch: MAIN_BRANCH, project: PROJECT,
  getState: freshState, git: gitIn, gitRun: gitRunIn, listWorktrees, mainMerges, workSettings, beside: () => credit.beside(),
  writeEnabled: WRITES_ENABLED, readyReminder: config.readyReminder.enabled, isPlanReached,
  // auto: a line the monitor writes by itself tells the owner nothing about a result (lib/result-delivery.js)
  announceReady: (id) => postFeedEntry({ id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), kind: 'info', ref: id, text: i18n.translate(config.language, 'ready.feed', { id }), auto: true, routine: true }),
});
// The facts of the health list (lib/health.js), looked at every HEALTH_EVERY_MS: a problem must show after its minute even when no file changes.
const SERVER_STARTED_MS = Date.now();
// A server started in a command sandbox may not list processes, for as long as it lives: known once `ps` answers, asked in the background
// (a hanging `ps` must not hold the server up). Until it is known, and while `ps` does not answer, there is nothing to say.
let sandboxed = null;
let sandboxAsking = false;
const isSandboxed = () => {
  if (sandboxed === null && !sandboxAsking) {
    sandboxAsking = true;
    require('./lib/platform').processListRefusedAsync().then((refused) => { sandboxed = refused; }, () => {}).finally(() => { sandboxAsking = false; });
  }
  return sandboxed === true;
};
// Our git guard in the repository from another version of AgentDesk (lib/guard-install.js): runs git in the background, at most every
// 10 minutes; the last answer stands meanwhile.
let gitGuard = { at: 0, stale: false };
const isGitGuardStale = () => {
  if (!isRecent(gitGuard.at, 10 * 60 * 1000)) {
    gitGuard = { ...gitGuard, at: Date.now() };
    require('./lib/guard-install').staleHookWarningAsync(config).then((text) => { gitGuard = { ...gitGuard, stale: Boolean(text) }; }, () => {});
  }
  return gitGuard.stale;
};
// «Ready now» runs git for some tasks: the health list takes it at most once a minute (the scheduler's own refresh is as often).
const READY_FOR_HEALTH_MS = 60 * 1000;
let readyForHealth = { at: 0, list: {} };
const healthFacts = async () => {
  // an update deleted the folder this server runs from: the page no longer loads, and the other checks may not either
  if (!fs.existsSync(__filename)) return { now: Date.now(), startedMs: SERVER_STARTED_MS, codeGone: true };
  const state = snapshot.state;
  if (!isRecent(readyForHealth.at, READY_FOR_HEALTH_MS)) {
    try { readyForHealth = { at: Date.now(), list: await scheduler.current() }; } catch (e) { readyForHealth = { at: Date.now(), list: {} }; console.error('health: the ready list failed', e && e.message); }
  }
  const list = readyForHealth.list || {};
  return {
    now: Date.now(), startedMs: SERVER_STARTED_MS,
    ownerSeen: readStateJsonOr(path.join(STATE_DIR, SEEN_FILE), {}), nudges: readStateJsonOr(path.join(STATE_DIR, 'hook-nudges.json'), {}),
    watcher: require('./lib/watcher-heartbeat').watcherStatus(STATE_DIR), lastSeenMs: require('./lib/watcher-heartbeat').lastSeenAt(STATE_DIR),
    janitor: janitorRuns ? janitorRuns.status() : null,
    config, env: process.env, gitHookStale: isGitGuardStale(),
    undelivered: healthUndelivered,
    ready: list.status === 'off' ? [] : list.ready || [],
    tasks: state.tasks || [], waits: state.taskWaits || {}, work: workSettings(), running: countAgents(state.workers), load: (machineCache || state.machine || {}).level || 'safe',
    sandboxed: isSandboxed(),
  };
};
let healthRunning = false;
const runHealth = async () => {
  if (!health || healthRunning || !snapshot) return;
  healthRunning = true;
  try { health.run(await healthFacts()); } catch (e) { console.error('health failed', e && e.message); } finally { healthRunning = false; }
};
// The next batch gate, started by the server itself when "autoGate" is on (lib/auto-gate.js). Loaded at the start only: a reader, a
// replay and a test-state instance never start a gate.
let autoGateRun = null; // its status() names what its last look found ("tried already: …"), for the coordinator's wake lines
const startAutoGate = () => {
  if (!WRITES_ENABLED) return;
  const { createAutoGate, serverDeps } = require('./lib/auto-gate');
  autoGateRun = createAutoGate({
    ...serverDeps({ stateDir: STATE_DIR, configFile: CONFIG_FILE, repo: PROJECT, language: config.language, translate: i18n.translate }),
    readState: freshState, git: (args) => gitIn(PROJECT, args),
    readLines: async () => { const list = await scheduler.current(); return [...(list.ready || []), ...(list.idle || [])]; },
  });
  autoGateRun.begin();
};
// The owner's picked clicks on each task, for the batch-end line (TASK-664): { TASK-n: ['<id> <type> <target>'] }. A failure names none.
const openClicksByTask = () => {
  try {
    const byTask = clicksByTask({ backlogDir: BACKLOG_DIR, clicks: readRequests(), about: aboutOfDetails(readDetails()) });
    return Object.fromEntries([...byTask].map(([task, clicks]) => [task, clicks.map((click) => `${click.id} ${click.type} ${click.target}`)]));
  } catch (e) { console.error('work watch: the open clicks could not be read', e && e.message); return {}; }
};
// The coordinator's wake on changes in the running work (lib/work-watch.js, lib/work-events.js, TASK-637): agents of any session,
// gates, the server's batches, recorded waits and ready work, compared after each rebuild and once a minute. Only the server that writes.
const autoGateOn = () => { try { return readSwitch(CONFIG_FILE, 'autoGate', false).enabled; } catch { return false; } };
workWatch = WRITES_ENABLED ? require('./lib/work-watch').createWorkWatch({
  stateDir: STATE_DIR,
  ...(Number(process.env.MONITOR_WORK_GAP_MS) > 0 ? { minGapMs: Number(process.env.MONITOR_WORK_GAP_MS) } : {}), // the variable: tests
  enabled: () => config.workWake.enabled,
  settings: () => config.workWake,
  readInputs: async () => {
    const state = await freshState();
    let facts = null;
    try { facts = await scheduler.stopFacts(); lastHoldFacts = facts; } catch (e) { console.error('work watch: the facts could not be read', e && e.message); }
    return {
      agents: Object.values(readStateJsonOr(path.join(STATE_DIR, 'agents.json'), {}) || {}),
      checks: readStateJsonOr(path.join(STATE_DIR, 'checks.json'), {}) || {},
      // a killed gate's record is no running gate (until the locks were read once, every record counts)
      ...(machineCache ? { gateRunning: (check) => isGateAlive(check, new Set(machineCache.gateIds || []), Date.now()) } : {}),
      autoGate: readStateJsonOr(path.join(STATE_DIR, 'auto-gate.json'), {}) || {},
      waits: state.taskWaits || {},
      facts,
      // the role line's session; with the role line off, the session the button watcher runs in
      coordinatorSession: String((readStateJsonOr(path.join(STATE_DIR, 'role-line.json'), {}) || {}).current || '') || require('./lib/watcher-heartbeat').watcherSession(STATE_DIR),
      autoGateOn: autoGateOn(),
      autoGateWhy: autoGateRun ? String(autoGateRun.status().why || '') : '',
      doneTasks: (state.tasks || []).filter((task) => task && task.status === 'Done').map((task) => String(task.id).toUpperCase()),
      openClicks: openClicksByTask(),
    };
  },
  log: (text) => console.error(text),
}) : null;
// A build that reflects everything written before this call (an in-flight build may have read the old files).
const rebuildFresh = async () => { if (building) await building; return rebuild(); };
// GET /api/schedule/ready-pass: anything on this computer can ask, so a pass runs at most once in READY_PASS_GAP_MS; a call while one
// runs, or within that time after it, gets its plan
const READY_PASS_GAP_MS = 3000;
const readyPass = lastResult(() => rebuildFresh().then(() => scheduler.current({ fresh: true, stamp: true })), { gapMs: READY_PASS_GAP_MS });

const sendJson = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
};
const REMOVED_ENDPOINTS = new Set(['/api/schedule/compare', '/api/schedule/learned']);
const gzipState = createGzipCache();
const sendState = (res, since, acceptEncoding = '') => {
  const json = currentJson();
  if (!json) return sendJson(res, 503, { error: 'state not ready', ...(buildFailure ? { reason: buildFailure.message, failingSince: buildFailure.since, failedBuilds: buildFailure.count, hint: buildFailureHint() } : {}) });
  // X-Monitor-Page: the page file's mtime. An open page reloads itself when it changes, so the owner never keeps an old layout.
  // (the dictionary counts as part of the page)
  // Only a page that compiles counts: a half-saved index.html or i18n.js must not reload open pages into a dead one.
  let page = '';
  try { page = mainPage().version; } catch {}
  const unchanged = Boolean(since && since === snapshot.rev);
  const packed = !unchanged && acceptsGzip(acceptEncoding) ? gzipState(json) : null;
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Monitor-Page': page, 'Vary': 'Accept-Encoding', ...(packed ? { 'Content-Encoding': 'gzip' } : {}) });
  if (unchanged) return res.end(JSON.stringify({ unchanged: true, rev: snapshot.rev, machine: snapshot.state.machine, net: currentNet(), health: snapshot.state.health, coordNow: snapshot.state.coordNow, generatedAt: snapshot.state.generatedAt }));
  res.end(packed || json);
};

// Deferred ids: decisions, user actions and tasks the owner parked from the monitor. The backlog status (or the card's status) is
// untouched; the monitor only hides them from the counts and the main list. One small JSON list per kind.
const deferredList = (fileName) => {
  const file = path.join(STATE_DIR, fileName);
  const read = () => deferredIds(file);
  const set = (id, on) => {
    const ids = read();
    if (on) ids.add(id); else ids.delete(id);
    fs.mkdirSync(STATE_DIR, { recursive: true });
    writeFileAtomic(file, `${JSON.stringify([...ids].sort(), null, 2)}\n`);
  };
  return { read, set };
};
const { read: deferredDecisions, set: setDecisionDeferred } = deferredList('deferred-decisions.json');
const DECISION_DEFER_TYPES = new Set(['defer_decision', 'undefer_decision']);
const { read: deferredUserActions, set: setUserActionDeferred } = deferredList('deferred-user-actions.json');
const USER_ACTION_DEFER_TYPES = new Set(['defer_user_action', 'undefer_user_action']);
const { read: deferredTasks, set: setTaskDeferred } = deferredList('deferred-tasks.json');
const TASK_DEFER_TYPES = new Set(['defer_task', 'undefer_task']);
const IDEA_DEFER_TYPES = new Set(['defer_suggestion', 'undefer_suggestion']); // written to the draft, so not always applied
const IDEA_DISMISS = 'dismiss_suggestion'; // the draft is archived by the server, so not always applied either
// «To decisions» on an idea: the coordinator opens a decision card from it (lib/idea-decision.js); the request carries the draft's title
const IDEA_TO_DECISION = 'suggestion_to_decision';
const IDEA_WRITE_TYPES = new Set([...IDEA_DEFER_TYPES, IDEA_DISMISS]);
const SELF_APPLIED_TYPES = new Set([...DECISION_DEFER_TYPES, ...USER_ACTION_DEFER_TYPES, ...TASK_DEFER_TYPES]);

// "Read" on the coordinator's answer to a note: applied here and not logged as a request, so it neither reaches the session nor waits for it.
const READ_ANSWER = 'read_answer';
// «Stop it» on a test run that outlived its starter's agent (TASK-685, decision-443): a request to the coordinator, who stops it. The server
// never stops a process for the page. Taken only for a run the state lists (state.orphanTests, by pid); nothing fills that list yet.
const STOP_TEST = 'stop_test';
const PID_TARGET = /^\d{1,9}$/;
const ACTION_TYPES = new Set([READ_ANSWER, STOP_TEST, 'start_task', 'decide', 'note', 'user_done', 'to_decision', 'cancel_task', 'delegate_step', 'skip_step', 'accept_suggestion', 'suggestion_to_decision', 'dismiss_suggestion', 'defer_suggestion', 'undefer_suggestion', 'defer_decision', 'undefer_decision', 'defer_user_action', 'undefer_user_action', 'defer_task', 'undefer_task']);
const SUGGESTION_TYPES = new Set(['accept_suggestion', IDEA_TO_DECISION, 'dismiss_suggestion', 'defer_suggestion', 'undefer_suggestion']);
const STEP_TYPES = new Set(['user_done', 'delegate_step', 'skip_step']);
const TASK_ID = /^TASK-\d{1,6}(?:\.\d+)*$/;
const DECISION_ID = /^decision-\d{1,6}$/;
const DRAFT_ID = /^DRAFT-\d{1,6}$/;
const USER_ACTION_ID = /^[\w.-]{1,64}$/;

const BUSY_ERROR = 'a request for this target is already pending';
// A «Later» whose request line is written but whose list could not be: the owner clicks again (the list write is the same each time).
const NOT_APPLIED_ERROR = 'recorded, not applied: click again';
// Clicks on a decision, user-action or suggestion card carry the card's content fingerprint (`fp`, see cardFingerprint).
const CARD_FP = /^[0-9a-f]{16}$/;
const CARD_CHANGED_ERROR = 'card changed';
const RELOAD_ERROR = 'reload the page';
const ONE_OPTION_ERROR = 'pick one option';
const cardKindOf = (type) => (type === 'decide' || type === NOTE_TYPE || DECISION_DEFER_TYPES.has(type) ? 'decision'
  : STEP_TYPES.has(type) || USER_ACTION_DEFER_TYPES.has(type) ? 'user_action' : SUGGESTION_TYPES.has(type) ? 'suggestion' : '');
// A note (the owner's free text, sent alone with the send button) never blocks a card and is never blocked: it settles nothing.
const findBusyRequest = (target) => { const isSpent = spentClickCheck(); return readRequests().find((r) => r.target === target && r.type !== NOTE_TYPE && isFreshOpenRequest(r) && !isSpent(r)); };
// The owner's typed note on a decision card ("comment"): sent with an option click (decide) or alone (type "note"). Plain text:
// \r\n becomes \n, other control characters are dropped, the ends are trimmed. Returns { comment } or { error }.
const COMMENT_MAX = 2000;
const cleanComment = (raw) => {
  if (typeof raw !== 'string') return { error: 'comment must be a string' };
  const comment = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (!comment) return { error: 'comment must not be empty' };
  if (comment.length > COMMENT_MAX) return { error: `comment must be up to ${COMMENT_MAX} chars` };
  return { comment };
};
// Returns an error string, or null when the action is acceptable against current state.
const validateAction = (a, state) => {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'body must be a JSON object';
  const extra = Object.keys(a).filter((k) => !['type', 'target', 'choice', 'note', 'comment', 'fp'].includes(k)); // clientId is taken off before
  if (extra.length) return `unknown fields: ${extra.join(', ')}`;
  if (!ACTION_TYPES.has(a.type) && !isSettingType(a.type)) return 'invalid type';
  if (typeof a.target !== 'string') return 'target must be a string';
  if (isSettingType(a.type)) {
    if (Object.keys(a).length > 2) return 'a setting takes only type and target';
    if (!changeOf(a.type, a.target)) return 'invalid setting';
    return refusalOf(a.type, a.target, readWorkSettings(config.root)) || null; // the saved file, not the state: the command may have set block since
  }
  if (a.type === READ_ANSWER) {
    if (Object.keys(a).length !== 3 || typeof a.fp !== 'string' || !CARD_FP.test(a.fp)) return 'read_answer takes type, target and fp';
    if (!DECISION_ID.test(a.target)) return 'invalid decision id';
    const note = state.notes.find((n) => n.target === a.target && n.stamp);
    if (!note) return 'no answer to mark as read';
    return note.stamp === a.fp ? null : CARD_CHANGED_ERROR; // corrected since the page showed it: the new text is still unread
  }
  const cardKind = cardKindOf(a.type);
  if (a.fp !== undefined && (!cardKind || typeof a.fp !== 'string' || !CARD_FP.test(a.fp))) return 'invalid fp';
  // a page from before the fingerprint sends none: refused, so the owner reloads instead of clicking text that may have changed
  if (cardKind && a.fp === undefined) return RELOAD_ERROR;
  // a click on a card whose options can be combined lists every option taken, so it has room for them
  const noteLimit = a.type === 'user_done' ? 1000 : a.type === 'decide' && isCombinable(a.target) ? COMBINED_NOTE_MAX : 300;
  if (a.note !== undefined && (typeof a.note !== 'string' || a.note.length > noteLimit)) return `note must be a string up to ${noteLimit} chars`;
  if (a.type !== 'decide' && a.choice !== undefined) return 'choice only allowed for decide';
  if (a.comment !== undefined && a.type !== 'decide' && a.type !== NOTE_TYPE) return 'comment only allowed for decide and note';
  if (a.comment !== undefined && cleanComment(a.comment).error) return cleanComment(a.comment).error;
  if (a.type === NOTE_TYPE) {
    if (a.note !== undefined) return 'a note request carries its text in "comment"';
    if (a.comment === undefined) return 'comment is required';
    if (!DECISION_ID.test(a.target)) return 'invalid decision id';
    const decision = state.decisions.find((d) => d.id === a.target);
    if (!decision) return 'unknown decision';
    if (!decision.open) return 'decision is not open';
    if (cardFingerprint('decision', decision) !== a.fp) return CARD_CHANGED_ERROR;
    return null; // never busy: see findBusyRequest
  }
  const task = state.tasks.find((t) => t.id === a.target);
  if (['start_task', 'to_decision', 'cancel_task'].includes(a.type)) {
    if (!TASK_ID.test(a.target) || !task) return 'unknown task';
    if (task.status !== 'To Do') return 'task is not To Do';
    if (a.type === 'start_task' && credit.beside().running.some((run) => run.task === a.target)) return 'task runs on Console credit';
    if (a.type === 'start_task' && isBehindRunning(a.target)) return START_BEHIND_ERROR;
    if (a.type === 'to_decision' && (task.labels || []).includes('needs-decision')) return 'task already needs a decision';
  } else if (TASK_DEFER_TYPES.has(a.type)) {
    if (!TASK_ID.test(a.target) || !task) return 'unknown task';
    if (task.status !== 'To Do') return 'task is not To Do';
    if (a.type === 'defer_task' && deferredTasks().has(a.target)) return 'task is already deferred';
    if (a.type === 'undefer_task' && !deferredTasks().has(a.target)) return 'task is not deferred';
  } else if (SUGGESTION_TYPES.has(a.type)) {
    const suggestion = DRAFT_ID.test(a.target) && state.suggestions.find((s) => s.id === a.target);
    if (!suggestion) return 'unknown suggestion';
    if (cardFingerprint('suggestion', suggestion) !== a.fp) return CARD_CHANGED_ERROR;
    if (a.type === 'defer_suggestion' && suggestion.deferred) return 'suggestion is already deferred';
    if (a.type === 'undefer_suggestion' && !suggestion.deferred) return 'suggestion is not deferred';
    if (a.type === IDEA_TO_DECISION && a.note !== undefined) return 'suggestion_to_decision takes no note';
    if (suggestion.inDecision) return 'suggestion already has a decision card';
    if (ideasBeingWritten.has(a.target)) return BUSY_ERROR;
  } else if (DECISION_DEFER_TYPES.has(a.type)) {
    if (!DECISION_ID.test(a.target)) return 'invalid decision id';
    const decision = state.decisions.find((d) => d.id === a.target);
    if (!decision) return 'unknown decision';
    if (!decision.open) return 'decision is not open';
    if (a.type === 'defer_decision' && deferredDecisions().has(a.target)) return 'decision is already deferred';
    if (a.type === 'undefer_decision' && !deferredDecisions().has(a.target)) return 'decision is not deferred';
    if (cardFingerprint('decision', decision) !== a.fp) return CARD_CHANGED_ERROR;
  } else if (USER_ACTION_DEFER_TYPES.has(a.type)) {
    if (!USER_ACTION_ID.test(a.target)) return 'invalid user action id';
    const step = readUserActions().find((u) => u.id === a.target);
    if (!step) return 'unknown user action';
    if (step.status !== 'open') return 'user action is not open';
    if (a.type === 'defer_user_action' && deferredUserActions().has(a.target)) return 'user action is already deferred';
    if (a.type === 'undefer_user_action' && !deferredUserActions().has(a.target)) return 'user action is not deferred';
    if (cardFingerprint('user_action', step) !== a.fp) return CARD_CHANGED_ERROR;
  } else if (a.type === STOP_TEST) {
    if (a.note !== undefined) return 'stop_test takes no note';
    if (!PID_TARGET.test(a.target)) return 'invalid process id';
    if (!(state.orphanTests || []).some((run) => String(run.pid) === a.target)) return 'unknown test run';
  } else if (STEP_TYPES.has(a.type)) {
    if (!USER_ACTION_ID.test(a.target)) return 'invalid user action id';
    const step = readUserActions().find((u) => u.id === a.target);
    if (!step) return 'unknown user action';
    if (step.status !== 'open') return 'user action is not open';
    if (a.type === 'delegate_step' && (!step.delegatable || step.phrase)) return 'this step cannot be delegated';
    if (a.type === 'user_done' && step.isQuestion && !(a.note || '').trim()) return 'an answer is required for this question';
    if (cardFingerprint('user_action', step) !== a.fp) return CARD_CHANGED_ERROR;
  } else {
    if (!DECISION_ID.test(a.target)) return 'invalid decision id';
    const decision = state.decisions.find((d) => d.id === a.target);
    if (!decision) return 'unknown decision';
    // a click settles its decision at once, so a second click meets a closed decision: say that the first one is still being handled
    if (!decision.open) return findBusyRequest(a.target) ? BUSY_ERROR : 'decision is not open';
    if (!['accepted', 'rejected'].includes(a.choice)) return 'choice must be accepted or rejected';
    if (cardFingerprint('decision', decision) !== a.fp) return CARD_CHANGED_ERROR;
    // "All" is a note that lists several options. Unless they can be combined, the note of a click names exactly one of them.
    const labels = decisionOptionLabels(a.target);
    if (a.note && labels.length >= 2 && !isCombinable(a.target) && !labels.includes(a.note.trim())) return ONE_OPTION_ERROR;
  }
  // An unanswered request blocks its card only while it is fresh. One left pending or picked past requests.staleAfterHours no
  // longer does (the page enables the button again at the same age); the new click closes it as superseded (lib/requests.js).
  if (findBusyRequest(a.target)) return BUSY_ERROR;
  return null;
};

// A Start click on a task that depends or waits on one an agent (or a run on Console credit) is working on: the launch hook would refuse its
// build, so the click is refused at once and the page says why (lib/start-overlap.js, the rule of the card and of the hook). Only a row with a
// sign of an agent at work holds, and a record that cannot be read refuses nothing.
const START_BEHIND_ERROR = 'task waits on a task that is being worked on';
const overlapConfig = () => ({ ...config, stateDir: STATE_DIR, backlogDir: BACKLOG_DIR });
const isBehindRunning = (id) => {
  try { return Boolean(startOverlap(overlapConfig(), [id])); } catch { return false; }
};
// The To Do tasks the page offers no Start for, as state.tasks[].startWait = { waitingOn, waitingMore } (a row's own fields). The running task
// behind one comes from the rule of the click's refusal above (lib/start-overlap.js), so the two cannot disagree; then the open tasks it
// waits on with nothing running: a recorded wait on a task, what the coordinator said, the backlog dependencies (as «Remaining»).
const startWaitsOf = ({ tasks, saidByTask, taskWaits }) => {
  const toDo = [...tasks.values()].filter((t) => t.status === 'To Do');
  let behind = new Map();
  try { behind = behindEach(overlapConfig(), toDo.map((t) => t.id)); } catch { /* a record that cannot be read refuses nothing */ }
  const tasksById = new Map([...tasks.values()].map((t) => [taskRefOf(t.id), t]));
  const isOpen = (ref, own) => Boolean(ref) && !sameTask(ref, own) && Boolean(taskIn(tasksById, ref)) && taskIn(tasksById, ref).status !== 'Done';
  return new Map(toDo.map((t) => {
    const id = taskRefOf(t.id);
    const recorded = taskWaits[t.id]?.on === 'task' ? taskRefOf(taskWaits[t.id].target) : '';
    const waits = [taskRefOf(behind.get(t.id)), isOpen(recorded, id) ? recorded : '',
      ...waitsOf({ row: { id, state: 'wait' }, said: saidByTask.get(id) || '', dependencies: t.dependencies, tasks: tasksById })].filter(Boolean);
    return [t.id, waitFieldsOf(waits.filter((one, i) => waits.findIndex((other) => sameTask(one, other)) === i))];
  }).filter(([, fields]) => fields.waitingOn));
};

const DETAILS_FILE = path.join(STATE_DIR, 'details.json');
const ARCHIVED_TASKS_DIR = path.join(BACKLOG_DIR, 'archive', 'tasks');
const ARCHIVED_DRAFTS_DIR = path.join(BACKLOG_DIR, 'archive', 'drafts');
const DECISION_DIR = path.join(BACKLOG_DIR, 'decisions');
const ARCHIVED_DECISIONS_DIR = path.join(BACKLOG_DIR, 'archive', 'decisions');

// details.json grows with every card (hundreds of KB): parsed again only when the file changed.
let detailsMemo = { stamp: '', value: {} };
const readDetails = () => {
  let stamp = '';
  try { const st = fs.statSync(DETAILS_FILE); stamp = `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return {}; }
  if (stamp !== detailsMemo.stamp) detailsMemo = { stamp, value: readJson(DETAILS_FILE) };
  return detailsMemo.value;
};

// The option labels of a decision's card (details.json), for the page's one-button-per-option row. A label is sent back as the
// note of the "decide" click, so one that is empty or longer than a note may be is left out (the page then shows Approve / Reject).
const OPTION_LABEL_MAX = 300;
const decisionOptionLabels = (id) => {
  const extra = readDetails()[id];
  if (!extra || typeof extra !== 'object' || !Array.isArray(extra.options)) return [];
  const labels = extra.options.map((o) => (o && typeof o === 'object' ? String(o.label || '').trim() : '')).filter((label) => label && label.length <= OPTION_LABEL_MAX);
  return [...new Set(labels)];
};
// The kinds the card gave its options, by label: a label without one is left out. Of a repeated label the first counts.
const decisionOptionKinds = (id, labels) => {
  const options = readDetails()[id]?.options;
  const found = labels.map((label) => [label, options.find((o) => String(o?.label || '').trim() === label)?.kind]).filter(([, kind]) => OPTION_KINDS.includes(kind));
  return found.length ? { kinds: Object.fromEntries(found) } : {};
};
// The pictures a card names, each with the address the page loads it from; the file's time in it, so a changed file is loaded
// again and an unchanged one comes from the browser's cache.
const picturesOf = (id) => {
  const pictures = shownPictures(config, readDetails()[id]?.pictures).map(({ name, said, path: file }) => {
    let changed = 0;
    try { changed = Math.round(fs.statSync(file).mtimeMs); } catch { /* gone since: the address answers 404 */ }
    return { name, src: `/api/picture?p=${encodeURIComponent(said)}&v=${changed}` };
  });
  return pictures.length ? { pictures } : {};
};
// The tasks a decision's card says it asks about (card.js "task"): [] for "none", undefined when the card says nothing.
const decisionAbout = (id) => {
  const said = readDetails()[id]?.task;
  return typeof said === 'string' && said.trim() ? taskRefs(said) : undefined;
};
// Can the owner take all the options at once? Only when the coordinator said so on the card (details.json, card.js "combinable").
const isCombinable = (id) => readDetails()[id]?.combinable === true;
const COMBINED_NOTE_MAX = 4000;
// The content fingerprint of a card the owner can click: a short sha256 over what the card says, its title, its summary and its
// options (label, effect and kind, from details.json, and whether they can be combined). /api/state sends it as `fp` on each decision, user action and suggestion, and the
// page sends it back with the click: a card whose text changed after the page drew it is refused, so a click is never applied to
// words the owner did not see. kind: 'decision' | 'user_action' | 'suggestion'.
const cardFingerprint = (kind, card) => {
  const extra = readDetails()[card.id];
  const own = extra && typeof extra === 'object' && !Array.isArray(extra) && (kind !== 'suggestion' || explainBelongsTo(extra, { ...card, kind })) ? extra : {};
  const options = Array.isArray(own.options) ? own.options.filter((o) => o && typeof o === 'object').map((o) => [String(o.label || ''), String(o.effect || ''), ...(o.kind ? [String(o.kind)] : [])]) : [];
  const summary = kind === 'user_action' ? [card.detail || '', card.command || '', card.risk || '', ...(card.phrase ? [card.phrase] : [])] : [card.summary || ''];
  const text = JSON.stringify([kind, card.id, String(card.title || ''), summary, typeof own.summary === 'string' ? own.summary : '', options, ...(own.combinable === true ? ['combinable'] : []), ...(Array.isArray(own.pictures) && own.pictures.length ? [['pictures', ...own.pictures]] : [])]);
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
};
const ensureDetailsFile = () => {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(DETAILS_FILE, '{}\n', { flag: 'wx' }); }
  catch (e) { if (e.code !== 'EEXIST') console.error('could not create details.json', e.message); }
};

// Every markdown file in dir whose name is prefix, or starts with "<prefix> ", and whose frontmatter id matches, staying inside dir.
// Read without blocking: one opened drawer looks into every worktree. A file is read again when its time or size changed.
const itemFileCache = new Map(); // real path -> { stamp, text, meta }
const ITEM_CACHE_MAX = 2000;
const ITEM_READS = 8;
const readItemFile = async (root, file) => {
  let full, stat;
  try { full = await fs.promises.realpath(file); stat = await fs.promises.stat(full); } catch { return null; }
  if (!isInFolder(root, full) || !isReadableFile(stat)) return null;
  const stamp = `${stat.mtimeMs}|${stat.ctimeMs}|${stat.size}|${stat.ino}`;
  const cached = itemFileCache.get(full);
  if (cached && cached.stamp === stamp) return { full, text: cached.text, meta: cached.meta };
  let text;
  try { text = await fs.promises.readFile(full, 'utf8'); } catch { return null; } // unreadable: the state's warnings say so
  const meta = parseFrontmatter(text);
  if (itemFileCache.size >= ITEM_CACHE_MAX) itemFileCache.clear();
  itemFileCache.set(full, { stamp, text, meta });
  return { full, text, meta };
};
const findItemFiles = async (dir, prefix, id) => {
  let names, root;
  try { names = await fs.promises.readdir(dir); root = await fs.promises.realpath(dir); } catch { return []; }
  const start = String(prefix).toLowerCase();
  // "task-12 - Title.md", or a bare "task-12.md" written by hand; a decision's prefix is its whole file name
  const wanted = names.filter((name) => { const lower = name.toLowerCase(); return lower.endsWith('.md') && (lower === start || lower === `${start}.md` || lower.startsWith(`${start} `)); });
  const found = await mapLimit(wanted, ITEM_READS, (name) => readItemFile(root, path.join(dir, name)), null);
  return found.filter((file) => file && String(file.meta.id || '').toLowerCase() === id.toLowerCase());
};

const findItemFile = async (dir, prefix, id) => (await findItemFiles(dir, prefix, id))[0] || null;

const between = (text, begin, end) => {
  const i = text.indexOf(begin);
  if (i < 0) return null;
  const j = text.indexOf(end, i + begin.length);
  return (j < 0 ? text.slice(i + begin.length) : text.slice(i + begin.length, j)).trim();
};

const parseChecklist = (block) => (block || '').split(/\r?\n/)
  .map((l) => l.match(/^\s*-\s+\[([ xX])\]\s+(?:#\d+\s+)?(.*)$/))
  .filter(Boolean)
  .map((m) => ({ text: m[2].trim(), done: m[1].toLowerCase() === 'x' }));

// Definition of Done: marker block if present, else a "## Definition of Done" heading section.
const parseDod = (body) => {
  const marked = between(body, '<!-- DOD:BEGIN -->', '<!-- DOD:END -->');
  if (marked !== null) return parseChecklist(marked);
  const m = body.match(/^##\s+Definition of Done\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  return m ? parseChecklist(m[1]) : [];
};

// The body under the front matter, with LF line ends (a file saved with CRLF reads the same). The caller's text is not changed:
// blobIdOf needs its bytes as they are.
const stripFrontmatter = (text) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');

const taskDocOf = (text) => {
  const body = stripFrontmatter(text);
  const { id: _id, created_date: created, updated_date: updated, ...meta } = parseFrontmatter(text);
  const section = (name) => between(body, `<!-- SECTION:${name}:BEGIN -->`, `<!-- SECTION:${name}:END -->`) || '';
  return {
    created, updated, notes: section('NOTES'),
    fields: { ...meta, description: section('DESCRIPTION'), plan: section('PLAN'), finalSummary: section('FINAL_SUMMARY') },
    lists: { acceptanceCriteria: parseChecklist(between(body, '<!-- AC:BEGIN -->', '<!-- AC:END -->')), definitionOfDone: parseDod(body) },
  };
};
// The tasks merges are claimed against (claimMerges), as the task list has them: the last state's rows, with this task as it reads now.
const tasksForClaims = (id, created, meta) => {
  const self = { ...meta, id, ...(created ? { created_date: created } : {}), ...taskRefsOf('', meta) };
  const listed = (snapshot?.state?.tasks || []).filter((t) => String(t.id).toUpperCase() !== String(id).toUpperCase());
  const row = (snapshot?.state?.tasks || []).find((t) => String(t.id).toUpperCase() === String(id).toUpperCase());
  return [...listed, row ? { ...row, ...self, refCommit: self.refCommit || row.refCommit || '' } : self];
};
// The records the drawer's task log is made of (lib/task-log.js).
const readTaskLog = (id, merge) => taskLog({
  id, merge,
  agents: [...Object.values(readJson(path.join(STATE_DIR, 'agents.json'))), ...archivedRows()],
  checks: gateResult.readChecks(readJson(path.join(STATE_DIR, 'checks.json'))),
  ledger: readStateTextOr(path.join(STATE_DIR, GATE_LEDGER), '').split('\n').flatMap((line) => { try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; } }),
  feed: readJsonl(FEED_FILE, shapeFeed),
});

// Same rule as the task list (readTasks): main's file with what the worktrees' branches changed in it; the archive last.
const readTaskDetails = async (id) => {
  await branchRefs();
  const [main, ...linked] = await listWorktrees();
  const newest = async (dir) => (await findItemFiles(dir, id.toLowerCase(), id)).sort((a, b) => stampOf(b.meta) - stampOf(a.meta))[0] || null;
  const own = await newest(tasksDirOf(main));
  const completed = await newest(COMPLETED_DIR);
  const away = completed || await newest(ARCHIVED_TASKS_DIR);
  const theirs = (await mapLimit(linked, ITEM_READS, async (wt) => ({ wt, file: await newest(tasksDirOf(wt)) }), {})).filter(({ file }) => file && file.text !== own?.text);
  const files = await taskBases.filesAt(main.head, theirs.map(({ wt }) => wt.head));
  const copies = theirs.map((copy) => ({ ...copy, blobs: files.get(copy.wt.head)?.get(id) || [] })).filter(({ file, blobs }) => !own || !blobs.includes(blobIdOf(asCommitted(file.text))));
  const olds = await taskBases.readTexts(copies.flatMap(({ blobs }) => blobs.slice(0, 1)));
  const settled = settleTask({
    main: own && taskDocOf(own.text), away: away && taskDocOf(away.text), mainUnread: !own && filesOfTasks(await markdownNames(tasksDirOf(main))).has(id),
    copies: copies.map(({ wt, file, blobs }) => ({ doc: taskDocOf(file.text), base: olds.has(blobs[0]) ? taskDocOf(olds.get(blobs[0])) : null, inBase: blobs.length > 0, branch: wt.branch })),
  });
  if (!settled && !away) return null;
  const archived = !settled && !completed;
  const { created, updated, fields: { description, plan, finalSummary, ...meta }, lists, notes } = settled ? settled.doc : taskDocOf(away.text);
  // a task in a running batch whose gate is filed under another of its tasks shows that gate (lib/gate-members.js)
  const allChecks = gateResult.readChecks(readJson(path.join(STATE_DIR, 'checks.json')));
  const isRunning = (c) => isGateAlive(c, new Set((machineCache && machineCache.gateIds) || []), Date.now());
  const ownCheck = allChecks[id] || null;
  const check = (!isRunning(ownCheck) && Object.values(allChecks).find((c) => c && isRunning(c) && Array.isArray(c.batch) && c.batch.some((one) => String(one).toUpperCase() === id))) || ownCheck;
  const branch = taskBranchNames(id).find((name) => refsCache.tips.has(name)) || '';
  const claimed = claimMerges(await mainMerges(), tasksForClaims(id, created, meta));
  const merge = taskMergeOf({ id, branch, tip: branch ? refsCache.tips.get(branch) || '' : '', refCommit: taskRefsOf('', meta).refCommit || '', merges: claimed, task: { ...meta, ...(created ? { created_date: created } : {}) }, tipMerged: !!branch && isBranchMerged(branch) });
  return {
    kind: 'task',
    id,
    log: readTaskLog(id, merge),
    ...meta,
    ...(created ? { created_date: created } : {}),
    ...(updated ? { updated_date: updated } : {}),
    archived, description, plan, finalSummary, notes, ...lists,
    check: check && {
      result: check.result || '', ...(check.interrupted ? { interrupted: true } : {}), commit: check.commit || '',
      ...(Array.isArray(check.batch) ? { batch: check.batch.filter((one) => typeof one === 'string' && /^TASK-\d+(?:\.\d+)*$/i.test(one)) } : {}), exitCode: check.exitCode ?? null, finishedAt: check.finishedAt || '',
      ...['passed', 'failed', 'skipped', 'total'].reduce((o, k) => (typeof check[k] === 'number' ? { ...o, [k]: check[k] } : o), {}),
      log: typeof check.log === 'string' && path.resolve(check.log).startsWith(STATE_DIR + path.sep) ? check.log : '',
    },
    merged: meta.status === 'Done' ? isMerged(id, claimed) : false,
  };
};

// A heading of Backlog.md's decision template with nothing but blank lines up to the next one or the end.
const EMPTY_DECISION_SECTION = /^##[ \t]+(?:Context|Decision|Consequences)[ \t]*$(?=\s*(?:^##[ \t]|(?![\s\S])))/gim;

const readDecisionDetails = async (id) => {
  const found = await findItemFile(DECISION_DIR, decisionFile(BACKLOG_DIR, id) || id, id);
  if (!found) return null;
  const body = stripFrontmatter(found.text).replace(/^<!-- SECTION:[A-Z_]+:(?:BEGIN|END) -->\n?/gm, ''); // the markers of newer Backlog.md versions are not text
  return { kind: 'decision', id, ...parseFrontmatter(found.text), body: body.replace(EMPTY_DECISION_SECTION, '').trim() };
};

// Draft ids are reused after archiving. With asOf (e.g. a feed entry's time), pick the draft that existed then:
// the newest copy (current or archived) created at or before asOf. Without it, the current draft.
const readDraftDetails = async (id, asOf = '') => {
  const current = (await findItemFiles(DRAFTS_DIR, id.toLowerCase(), id)).map((f) => ({ ...f, archived: false }));
  const archivedCopies = (await findItemFiles(ARCHIVED_DRAFTS_DIR, id.toLowerCase(), id)).map((f) => ({ ...f, archived: true }));
  const created = (f) => String(f.meta.created_date || '');
  let found = current[0] || null;
  if (asOf) {
    const asOfMs = Date.parse(asOf);
    const existed = [...current, ...archivedCopies]
      .filter((f) => !Number.isNaN(asOfMs) && Date.parse(created(f)) <= asOfMs)
      .sort((a, b) => created(b).localeCompare(created(a)));
    found = existed[0] || found || null;
  }
  if (!found && !current.length) found = archivedCopies.sort((a, b) => created(b).localeCompare(created(a)))[0] || null;
  if (!found) return null;
  const body = stripFrontmatter(found.text);
  const meta = found.meta;
  return {
    kind: 'suggestion',
    id,
    ...meta,
    archived: found.archived,
    // An older draft that used to have this id: show it read-only, without the current draft's buttons.
    historic: found.archived,
    isSuggestion: (meta.labels || []).includes('suggestion'),
    description: descriptionOf(found.text),
    acceptanceCriteria: parseChecklist(between(body, '<!-- AC:BEGIN -->', '<!-- AC:END -->')),
    plan: between(body, '<!-- SECTION:PLAN:BEGIN -->', '<!-- SECTION:PLAN:END -->') || '',
    notes: between(body, '<!-- SECTION:NOTES:BEGIN -->', '<!-- SECTION:NOTES:END -->') || '',
  };
};

// Draft ids get reused after archiving, so a draft's explanation must name the draft it was written for
// (title and/or createdDate). Untagged draft entries are treated as stale. Task/decision ids are never reused.
const explainBelongsTo = (extra, item) => {
  if (item.kind !== 'suggestion') return true;
  const hasTitle = typeof extra.title === 'string' && extra.title.trim() !== '';
  const hasCreated = typeof extra.createdDate === 'string' && extra.createdDate.trim() !== '';
  if (!hasTitle && !hasCreated) return false;
  if (hasTitle && extra.title.trim() !== String(item.title || '').trim()) return false;
  if (hasCreated && extra.createdDate.trim() !== String(item.created_date || '').trim()) return false;
  return true;
};

const readItemDetails = async (id, asOf = '') => {
  let item = null;
  if (TASK_ID.test(id)) item = await readTaskDetails(id);
  else if (DRAFT_ID.test(id)) item = await readDraftDetails(id, asOf);
  else if (DECISION_ID.test(id)) item = await readDecisionDetails(id);
  else {
    const step = readUserActions().find((u) => u.id === id);
    if (step) item = { kind: 'user_action', ...step };
  }
  if (!item) return null;
  const extra = readDetails()[id];
  if (extra && typeof extra === 'object' && !Array.isArray(extra) && explainBelongsTo(extra, item)) {
    item.explain = {
      summary: typeof extra.summary === 'string' ? extra.summary : '',
      options: Array.isArray(extra.options) ? extra.options.filter((o) => o && typeof o === 'object')
        .map((o) => ({ label: String(o.label || ''), effect: String(o.effect || '') })) : [],
      recommendation: typeof extra.recommendation === 'string' ? extra.recommendation : typeof extra.recommend === 'string' ? extra.recommend : '',
    };
  }
  return item;
};

const handleItem = async (res, rawId, query = '') => {
  let id;
  try { id = decodeURIComponent(rawId); } catch { return sendJson(res, 400, { error: 'invalid id' }); }
  const looksTyped = /^(task|decision|draft)-/i.test(id);
  const valid = TASK_ID.test(id) || DECISION_ID.test(id) || DRAFT_ID.test(id) || (!looksTyped && USER_ACTION_ID.test(id) && !/^\.+$/.test(id));
  if (!valid) return sendJson(res, 400, { error: 'invalid id' });
  const asOf = new URLSearchParams(query).get('asOf') || '';
  const item = await readItemDetails(id, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(asOf) ? asOf : '');
  if (!item) return sendJson(res, 404, { error: 'not found' });
  sendJson(res, 200, item);
};

// A JSON body from the page or a local tool: refused unless it comes with our origin and the header no other site can send.
const withJsonBody = (req, res, use, failCode = 500) => {
  if (!ALLOWED_ORIGINS.has(req.headers.origin) || req.headers['x-agentdesk'] !== '1') return sendJson(res, 403, { error: 'forbidden' });
  // the page's cookie comes with the page; after a server restart its old one is refused and the page asks for the page head again
  if (!tokenMatches(req)) return sendJson(res, 403, { error: 'stale token' });
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return sendJson(res, 415, { error: 'content-type must be application/json' });
  let size = 0;
  const chunks = [];
  let aborted = false;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (aborted) { if (size > MAX_BODY * 4) req.destroy(); return; } // a sender that never stops is cut off
    if (size > MAX_BODY) {
      // answered before the rest arrives, and the rest is read and dropped: a reset connection reached the page as "no server"
      aborted = true; res.setHeader('Connection', 'close'); sendJson(res, 413, { error: 'body too large' });
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', async () => {
    if (aborted) return;
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return sendJson(res, 400, { error: 'invalid JSON' }); }
    // a handler that rejects still answers: the browser's request hung until its own timeout
    Promise.resolve().then(() => use(body)).catch((e) => {
      console.error('request failed', e && e.message);
      if (!res.headersSent) sendJson(res, failCode, { error: 'internal error' });
    });
  });
};
const handleAction = (req, res) => {
  withJsonBody(req, res, async (action) => {
    // clientId: the page's own id for one click, sent again when it retries after an answer that never came. A click the server
    // already took is answered with that same request, never a second one (a note or a defer would otherwise be recorded twice).
    const clientId = action && typeof action === 'object' && !Array.isArray(action) ? action.clientId : undefined;
    if (clientId !== undefined) {
      if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return sendJson(res, 400, { error: 'invalid clientId' });
      delete action.clientId;
    }
    const run = () => runAction(action, clientId).catch((e) => { console.error('action failed', e && e.message); return [500, { error: 'internal error' }]; });
    const [code, body] = clientId ? await clientClicks.take(clientId, run) : await run();
    sendJson(res, code, body);
  });
};
// Work on the owner's Console credit: the whole interface, and what proves a click there, is in lib/credit-service.js. This server starts
// the runs, and the coordinator starts none and closes none. A changed setting of it is told like the page's others: a line in requests.jsonl
// that is done already, vouched for like a click. No click can ask for one: validateAction knows none of these types.
const tellCreditChange = (change) => {
  const request = { id: crypto.randomBytes(8).toString('hex'), ...change, createdAt: new Date().toISOString(), status: 'done' };
  fs.mkdirSync(STATE_DIR, { recursive: true });
  issuedRequests.set(request.id, issuedCopy(request));
  persistIssued();
  addRequest(REQUESTS_FILE, request, { staleAfterHours: config.requests.staleAfterHours });
};
const credit = (reader.makeCredit || createCredit)({
  version: ABOUT.version,
  name: config.name, root: config.root, repo: config.repo, worktreesDir: config.worktreesDir, base: config.mainBranch, language: config.language, isReadOnly: !WRITES_ENABLED,
  stateDir: STATE_DIR, work: workSettings, readTask: (id) => readItemDetails(id), findTasks: (left) => scheduler.creditTasks(left),
  readWorkers: async () => { const { workers, archivedWorkers } = await freshState(); return [...workers, ...archivedWorkers, ...recentlyArchived()]; },
  // chooses a moment at most, and is not asked yet (scheduler/credit-share.js)
  isPlanReached,
  isAsked: (id) => readRequests().some((request) => request.target === id && ['pending', 'picked'].includes(request.status)),
  post: (line) => postFeedEntry({ id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), ...line }),
  onChange: tellCreditChange,
});
if (!reader.isReader) process.on('exit', () => credit.close());
const handleCredit = (req, res, name) => {
  if (!name && req.method === 'GET') return credit.state().then((state) => sendJson(res, 200, state)).catch((e) => { console.error('credit: the state could not be read', (e && e.code) || 'error'); if (!res.headersSent) sendJson(res, 500, { error: 'internal error' }); });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  // from control.js, with the token of local tools: it permits nothing by itself (credit-host.js THE DOOR)
  if (name === 'restart') return withJsonBody(req, res, async () => sendJson(res, 200, await credit.announce()), 503);
  const proofs = { hasCookie: isSecret(cookieOf(req, PAGE_COOKIE), PAGE_SECRET) };
  return withJsonBody(req, res, async (body) => { const [code, answer] = await credit.handle(name, body, proofs); sendJson(res, code, answer); }, 503);
};
// The clicks behind the clientIds this server took (lib/client-clicks.js); older ones are found by the clientId on their request line.
const CLIENT_ID = /^[\w-]{8,64}$/;
const clientClicks = createClientClicks({ lookup: (clientId) => readRequests().find((r) => r.clientId === clientId) || null });
const CARD_CLOSING_TYPES = { user_done: 'done', skip_step: 'skipped' };
const closeUserActionCard = (id, status) => updateJson(USER_ACTIONS_FILE, (actions) => {
  if (actions[id] && typeof actions[id] === 'object' && actions[id].status !== 'done' && actions[id].status !== 'skipped') actions[id] = { ...actions[id], status, doneAt: new Date().toISOString(), closedBy: 'owner' };
});
// The page's settings (lib/work-settings.js) are kept outside the project, where a server started in a command sandbox may not write.
const SETTING_ERROR = 'setting not saved';
const applySetting = (action) => {
  if (!WRITES_ENABLED) throw new Error('this instance only shows recorded state');
  return changeWorkSettings(config.root, changeOf(action.type, action.target));
};
const settingFailure = (e) => (['EPERM', 'EACCES', 'EROFS'].includes(e && e.code)
  ? { code: e.code, hint: 'The monitor server may not read or write ~/.agentdesk. It was probably started inside the command sandbox: stop it, then start it outside the sandbox.' }
  : { hint: 'The file under ~/.agentdesk could not be written. The server log says why.' });
// «Later», «Back to suggestions» or «Dismiss» on an idea, after its request is on file (marked `writing`) and the click is answered.
// A write that fails leaves the request pending: the idea goes back to where its draft says, and the click waits for the coordinator.
const writeIdea = async (request) => {
  let written = false;
  try { written = request.type === IDEA_DISMISS ? await archiveIdea(request.target, request.note) : await applyIdeaLater(request.target, request.type === 'defer_suggestion'); }
  catch (e) { console.error('could not write the click on the idea', request.target, e && e.message); }
  try { endWrite(REQUESTS_FILE, request.id, written); }
  catch (e) { console.error('could not record the end of the write', request.target, e && e.message); }
  ideasBeingWritten.delete(request.target);
  await rebuildFresh();
};
// A click on an option that only puts the choice off ("Later") is no answer: it is recorded as a defer, so the card stays open in the
// deferred list. The note keeps which option it was. On a combinable card the note lists the options taken: only when every one of them
// puts the choice off is it a defer. A note typed with it is also recorded (recordDeferralNote).
const asDeferral = (action) => {
  if (action.type !== 'decide') return action;
  const said = String(action.note || '').trim();
  const labels = decisionOptionLabels(action.target);
  const taken = labels.includes(said) ? [said] : isCombinable(action.target) ? listedLabels(said, labels) : [];
  const details = readDetails()[action.target];
  return taken.length && taken.every((label) => isPostponed(label, details)) ? { ...action, type: 'defer_decision' } : action;
};
// The note typed with "Later" goes the way of a note sent alone: a pending request of its own, which every watcher prints until the
// coordinator closes it with an answer. It carries no clientId: a retry of the click is answered with the defer itself.
const recordDeferralNote = ({ target, comment, createdAt }, cardFp) => {
  const note = { id: crypto.randomBytes(8).toString('hex'), type: NOTE_TYPE, target, choice: null, note: '', comment, decisionDate: decisionFacts(BACKLOG_DIR, target)?.date || '', cardFp, createdAt, status: 'pending' };
  issuedRequests.set(note.id, issuedCopy(note));
  persistIssued();
  addRequest(REQUESTS_FILE, note, { staleAfterHours: config.requests.staleAfterHours });
};
const ideaTitleOf = (id) => String(readSuggestions().find((idea) => idea.id === id)?.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
const runAction = async (action, clientId) => {
  let error;
  try {
    // a card click is checked against the card's text as it is now: a backlog file edited since the last build is read first
    if (action && typeof action === 'object' && cardKindOf(action.type) && await backlogChangedSinceSnapshot(true)) await rebuildFresh();
    error = validateAction(action, await freshState());
  }
  catch (e) { console.error('action check failed', e && e.message); return [503, { error: 'state not ready' }]; }
  if (error === BLOCK_HELD) await rebuildFresh().catch(() => {}); // block was set in a terminal since the last state: the next /api/state shows it
  if (error) return [400, { error }];
  action = asDeferral(action); // checked above as the click it was
  // another process may hold the lock of a file this click writes: waited for here, where the page and the hooks still get answers
  await lockFreed(`${REQUESTS_FILE}.lock`);
  if (CARD_CLOSING_TYPES[action.type]) await lockFreed(`${USER_ACTIONS_FILE}.lock`);
  if (action.type === READ_ANSWER) {
    const requests = readRequests();
    const note = requests.find((r) => r.type === NOTE_TYPE && r.target === action.target); // the newest one, as in latestNotes
    try { markAnswerRead(STATE_DIR, { id: note.id, stamp: action.fp }, new Set(requests.map((r) => r.id))); }
    catch (e) { console.error('could not mark the answer as read', e && e.message); return [500, { error: 'could not record request' }]; }
    await rebuildFresh();
    return [200, { type: action.type, target: action.target }];
  }
  const request = {
    id: crypto.randomBytes(8).toString('hex'),
    type: action.type,
    target: action.target,
    choice: action.type === 'decide' ? action.choice : null,
    // «To decisions»: the draft's title, written here, so the coordinator can check it against the draft (draft ids are reused)
    note: action.type === IDEA_TO_DECISION ? ideaTitleOf(action.target) : STEP_TYPES.has(action.type) ? (action.note || '').trim() : action.note || '',
    ...(action.comment !== undefined ? { comment: cleanComment(action.comment).comment } : {}),
    ...(clientId ? { clientId } : {}),
    ...(action.type === 'decide' || action.type === NOTE_TYPE ? { decisionDate: decisionFacts(BACKLOG_DIR, action.target)?.date || '' } : {}), // which decision had this id (lib/decisions.js)
    ...(action.type === NOTE_TYPE ? { cardFp: action.fp } : {}), // what the card said when the note was sent (lib/owner-wait.js)
    createdAt: new Date().toISOString(),
    status: SELF_APPLIED_TYPES.has(action.type) || isSettingType(action.type) ? 'done' : 'pending',
    ...(IDEA_WRITE_TYPES.has(action.type) ? { writing: true } : {}), // the watcher passes over it until the draft is written
  };
  let setting = null;
  if (isSettingType(action.type)) {
    try { setting = applySetting(action); }
    catch (e) {
      if (e.message === BLOCK_HELD) return [400, { error: BLOCK_HELD }]; // set in a terminal a moment ago
      console.error('could not save the setting', e && e.message); return [500, { error: SETTING_ERROR, ...settingFailure(e) }];
    }
    if (!setting.changed) return [200, { ...request, unchanged: true }]; // clicked in a page that was behind: nothing to tell the session
  }
  // Defer/undefer is applied here, so nothing is left for the coordinator; the row is logged as done and the watcher still prints it.
  // An idea's is written to its draft after the request is recorded, so a click that could not be recorded changes nothing.
  // decide / to_decision are settled here too (the backlog write), but stay pending: the coordinator acts on the answer.
  const settlesCard = action.type === 'decide' || action.type === 'to_decision';
  let settled = null;
  const unvouch = () => { issuedRequests.delete(request.id); persistIssued(); };
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    // written under the requests lock, after one more look at the file: two clicks at once produce one request
    // vouched for (and on disk) before the line is written: a crash between the two never turns the owner's click into an unverified one
    issuedRequests.set(request.id, issuedCopy(request));
    persistIssued();
    const added = addRequest(REQUESTS_FILE, request, { staleAfterHours: config.requests.staleAfterHours, isOutdated: spentClickCheck() });
    if (added.busy) { unvouch(); setting?.undo(); return [400, { error: BUSY_ERROR }]; }
  } catch (e) {
    console.error('could not record request', e && e.message);
    try { unvouch(); } catch { /* logged by persistIssued */ }
    try { setting?.undo(); } catch (again) { console.error('could not put the setting back', again && again.message); }
    return [500, { error: 'could not record request' }];
  }
  // The request line is written from here on: a step that fails now is logged. A click the server applies itself (a deferral) is then
  // answered as not applied, so the owner clicks again; any other is answered as recorded: the coordinator acts on its line.
  if (action.type === 'defer_decision' && request.comment !== undefined) {
    try { recordDeferralNote(request, action.fp); } catch (e) { console.error('the request is recorded, but applying it here failed', action.type, action.target, e && e.message); }
  }
  try {
    if (DECISION_DEFER_TYPES.has(action.type)) setDecisionDeferred(action.target, action.type === 'defer_decision');
    else if (USER_ACTION_DEFER_TYPES.has(action.type)) setUserActionDeferred(action.target, action.type === 'defer_user_action');
    else if (TASK_DEFER_TYPES.has(action.type)) setTaskDeferred(action.target, action.type === 'defer_task');
    else if (IDEA_WRITE_TYPES.has(action.type)) {
      // in the same tick as the check above; a dismissed idea keeps its place until its draft is archived
      const later = action.type === IDEA_DISMISS ? Boolean(readSuggestions().find((idea) => idea.id === action.target)?.deferred) : action.type === 'defer_suggestion';
      ideasBeingWritten.set(action.target, later);
      writeIdea(request).catch((e) => console.error('could not write the click on the idea', action.target, e && e.message));
    }
    // started in this same tick (no await since the request was written), so a state build cannot start a second write
    if (settlesCard) settled = settleCard(request);
  } catch (e) {
    console.error('the request is recorded, but applying it here failed', action.type, action.target, e && e.message);
    if (SELF_APPLIED_TYPES.has(action.type)) return [500, { error: NOT_APPLIED_ERROR }];
  }
  if (settlesCard) await settled; // a failed write is logged and retried; the decision is shown closed from the request alone
  // «Done» / «Skip» on a manual step close the card itself at once; the coordinator's later reply only closes the request.
  // The request is already written: a failed card write is logged and never turns the owner's click into an error.
  if (CARD_CLOSING_TYPES[action.type]) {
    try { closeUserActionCard(action.target, CARD_CLOSING_TYPES[action.type]); } catch (e) { console.error('could not close the user-action card', action.target, e && e.message); }
  }
  await rebuildFresh(); // every click settles its card from the owner's side: the next /api/state already shows it (hand count, ownerWaiting)
  return [200, request];
};

if (!reader.isReader) { ensureDetailsFile(); ensureDeployFile(); }

// Which request ids this server stands behind: the ones it wrote itself since it started, plus the ones already in the file
// when it started. The button watcher asks (/api/requests/issued) before it shows a click to the coordinator: a line that some
// other process appended to requests.jsonl while the server was running is reported as UNVERIFIED instead of as the owner's click.
// The id alone is not enough: a line that reuses an old id with another type or target would pass. So the server keeps WHAT each
// request was (type, target, choice, note) and hands that copy to the watcher, which prints the server's copy and flags a file
// line that says something else. For the requests already in the file at start, it is the first line of each id that counts.
// Since 0.2.1 that start-time trust comes from the server's own ledger (lib/issued-ledger.js): a line appended while the server
// was down is not adopted. The first start without a ledger adopts the file as before.
const issuedStart = loadIssued(STATE_DIR, readJsonl(REQUESTS_FILE, (r) => (r && typeof r === 'object' && typeof r.id === 'string' ? r : null)), { isUnread: brokenJson.has(REQUESTS_FILE) });
const issuedRequests = issuedStart.issued;
if (issuedStart.unvouched.length && !reader.isReader) console.error(`${new Date().toISOString()} ${issuedStart.unvouched.length} request line(s) in requests.jsonl were not written by this server (not in its ledger): the watcher shows them as UNVERIFIED (${issuedStart.unvouched.slice(0, 5).join(', ')})`);
const persistIssued = () => { try { saveLedger(STATE_DIR, issuedRequests); } catch (e) { console.error('could not save the issued-requests ledger', e && e.message); } };
if (!brokenJson.has(REQUESTS_FILE) && !reader.isReader) persistIssued();
const handleIssued = (res, query) => {
  const ids = (new URLSearchParams(query).get('ids') || '').split(',').filter((id) => /^[0-9a-f]{8,32}$/.test(id)).slice(0, 200);
  const known = ids.filter((id) => issuedRequests.has(id));
  sendJson(res, 200, { known, unknown: ids.filter((id) => !issuedRequests.has(id)), requests: Object.fromEntries(known.map((id) => [id, issuedRequests.get(id)])) });
};

// Service-area map: /map page, places points, and the saved GeoJSON boundary (previous version kept as .prev).
const AREA_FILE = path.join(STATE_DIR, 'service-area.geojson');
const POINTS_FILE = path.join(STATE_DIR, 'places-points.json');
const MAX_AREA_BODY = 512 * 1024;
const validRing = (r) => Array.isArray(r) && r.length >= 4 && r.every((c) => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90);
const validPolygon = (p) => Array.isArray(p) && p.length > 0 && p.every(validRing);
const validArea = (g) => g && g.type === 'FeatureCollection' && Array.isArray(g.features) && g.features.length > 0 && g.features.every((f) => f && f.type === 'Feature' && f.geometry
  && ((f.geometry.type === 'Polygon' && validPolygon(f.geometry.coordinates)) || (f.geometry.type === 'MultiPolygon' && Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.every(validPolygon))));
// A save needs the same per-start token as a click: the /map page sets it as the same cookie as the main page.
const handleAreaSave = (req, res) => {
  if (!WRITES_ENABLED) return sendJson(res, 403, { error: 'this instance only shows recorded state' });
  if (!ALLOWED_ORIGINS.has(req.headers.origin) || req.headers['x-agentdesk'] !== '1') return sendJson(res, 403, { error: 'forbidden' });
  if (!tokenMatches(req)) return sendJson(res, 403, { error: 'stale token' });
  let size = 0; const chunks = []; let aborted = false;
  req.on('data', (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > MAX_AREA_BODY) { aborted = true; sendJson(res, 413, { error: 'body too large' }); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (aborted) return;
    let geo;
    try { geo = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return sendJson(res, 400, { error: 'invalid JSON' }); }
    if (!validArea(geo)) return sendJson(res, 400, { error: 'invalid GeoJSON polygon' });
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      if (fs.existsSync(AREA_FILE)) writeFileAtomic(`${AREA_FILE}.prev`, readStateText(AREA_FILE));
      writeFileAtomic(AREA_FILE, `${JSON.stringify(geo)}\n`);
    } catch { return sendJson(res, 500, { error: 'could not save' }); }
    sendJson(res, 200, { ok: true });
  });
};
const handleMapRoute = (req, res, pathname) => {
  if (pathname === '/api/map/area' && req.method === 'POST') return handleAreaSave(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
  if (pathname === '/map') return sendPage(res, config.pages.map, MAP_CSP);
  const file = pathname === '/api/map/points' ? POINTS_FILE : AREA_FILE;
  let text;
  const mapHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  try { text = readStateText(file); } catch { res.writeHead(404, mapHeaders); return res.end(JSON.stringify({ error: 'not found' })); }
  res.writeHead(200, mapHeaders);
  return res.end(text);
};

// A page file is read whole (a missing file answers 500; a stream error used to crash the server).
// The main page gets a CSP: only its own inline code, and requests only back to this server.
const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// The optional /map page is the project's own file. It may load a map library from a CDN and tiles over https, but it can only
// talk back to this server and can never be framed by another site.
const MAP_CSP = "default-src 'none'; script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://unpkg.com https://cdn.jsdelivr.net; style-src 'unsafe-inline' https://cdnjs.cloudflare.com https://unpkg.com https://cdn.jsdelivr.net; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// Slots the server fills in the main page: the title, the default language and direction (config `language`; the viewer's own
// choice is applied by the page), and the dictionary, which goes inside the page's script because the CSP allows inline code only.
const PAGE_TITLE_SLOT = '{{MONITOR_TITLE}}';
const PAGE_LANG_SLOT = '{{MONITOR_LANG}}';
const PAGE_DIR_SLOT = '{{MONITOR_DIR}}';
const PAGE_I18N_SLOT = '/*{{MONITOR_I18N}}*/';
const I18N_FILE = path.join(__dirname, 'i18n.js');
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const fillPage = (html, dictionary) => {
  const language = i18n.normalize(config.language);
  return String(html).split(PAGE_TITLE_SLOT).join(escapeHtml(config.title)).split(PAGE_LANG_SLOT).join(language).split(PAGE_DIR_SLOT).join(i18n.direction[language]).split(PAGE_I18N_SLOT).join(dictionary);
};

// Page guard. Agents edit index.html and i18n.js in place while the owner has the page open, and one missing comma once left
// the whole page blank (every inline script is one program). So the assembled page is compiled (never run) before it is served;
// one that does not compile is replaced by the last good copy, with one line saying so, and open pages are not told to reload.
// The last good copy is kept on disk too, so a restart while a file is broken still has something to show.
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
const PAGE_GOOD_FILE = path.join(STATE_DIR, 'page-last-good.json');
const scriptErrorIn = (html) => {
  for (const found of html.matchAll(INLINE_SCRIPT)) {
    try { new vm.Script(found[1], { filename: 'index.html' }); } catch (e) { return e; }
  }
  return null;
};
let goodPage = null; // { key, version, html }
let pageProblem = null; // { key, message, since }
const loadSavedPage = () => {
  const saved = readStateJsonOr(PAGE_GOOD_FILE, null);
  return saved && typeof saved.html === 'string' ? { key: '', version: String(saved.version || ''), html: saved.html } : null;
};
const mainPage = () => {
  const pageFile = path.resolve(__dirname, process.env.MONITOR_INDEX || 'index.html');
  const stats = [pageFile, I18N_FILE].map((f) => fs.statSync(f));
  const key = stats.map((st) => `${st.mtimeMs}:${st.size}`).join('|');
  if (goodPage && goodPage.key === key) return goodPage;
  if (pageProblem && pageProblem.key === key) return goodPage || (goodPage = loadSavedPage()) || { version: '', html: '' };
  const html = fillPage(fs.readFileSync(pageFile, 'utf8'), fs.readFileSync(I18N_FILE, 'utf8'));
  const error = scriptErrorIn(html);
  if (error) {
    pageProblem = { key, message: String(error.message || error).slice(0, 200), since: new Date().toISOString() };
    console.error(`${pageProblem.since} page guard: index.html or i18n.js does not compile (${pageProblem.message}); serving the last good copy`);
    return goodPage || (goodPage = loadSavedPage()) || { version: '', html: '' };
  }
  pageProblem = null;
  goodPage = { key, version: String(Math.round(Math.max(...stats.map((st) => st.mtimeMs)))), html };
  try { writeFileAtomic(PAGE_GOOD_FILE, JSON.stringify({ version: goodPage.version, savedAt: new Date().toISOString(), html })); } catch (e) { console.error('page guard: could not save the last good page', e.message); }
  return goodPage;
};
const brokenPageNote = () => `<div role="alert" style="position:sticky;top:0;z-index:9999;padding:4px 12px;font:12px/1.5 system-ui,sans-serif;background:#7a2e0e;color:#fff">${escapeHtml(i18n.translate(config.language, 'server.page.broken', { error: pageProblem.message }))}</div>`;
function sendMainPage(res, csp) {
  let page;
  try { page = mainPage(); } catch (e) { console.error('page unavailable', e && e.message); return sendJson(res, 500, { error: 'page unavailable' }); }
  if (!page.html) return sendJson(res, 500, { error: 'page does not compile and there is no good copy yet', detail: pageProblem && pageProblem.message });
  const html = pageProblem ? page.html.replace(/<body[^>]*>/i, (tag) => tag + brokenPageNote()) : page.html;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp, 'Set-Cookie': PAGE_COOKIES });
  res.end(html);
}

// GET /api/picture?p=<path>: a picture some card lists, and nothing else (lib/card-pictures.js). Only for a page that holds this
// monitor's cookie, and no other origin may embed it. An SVG opened by its address is a page: the sandbox keeps its scripts off.
function handlePicture(req, res, query) {
  if (!sameToken(cookieToken(req))) return sendJson(res, 403, { error: 'forbidden' });
  const file = listedPicture(config, readDetails(), new URLSearchParams(query).get('p'));
  let data = null;
  if (file) {
    let fd;
    try {
      // the real file was just checked: a link put in its place since is not followed
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      const stat = fs.fstatSync(fd);
      if (stat.isFile() && stat.size <= PICTURE_MAX_BYTES) data = fs.readFileSync(fd);
    } catch { /* gone or unreadable: not found */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  if (!data) return sendJson(res, 404, { error: 'not found' });
  res.writeHead(200, { 'Content-Type': pictureType(file), 'Content-Length': data.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
  res.end(data);
}

// POST /api/picture/open {picture}: a picture some card lists, opened on this machine in the system's photos app (decision-365).
// The same proofs as a click (withJsonBody); the text sent is only compared with what the cards store, and the file opened is
// the real one, checked again under backlog/docs. An SVG is never opened: the page links it to GET /api/picture instead.
// PICTURE_OPENER: a stand-in program for tests, read once from this server's own start; a request cannot set it.
const PICTURE_OPENER = path.isAbsolute(process.env.AGENTDESK_PICTURE_OPENER || '') ? process.env.AGENTDESK_PICTURE_OPENER : '';
const handlePictureOpen = (req, res) => {
  if (REPLAY) return sendJson(res, 403, { error: 'forbidden' });
  withJsonBody(req, res, async (body) => {
    const said = body && typeof body === 'object' ? body.picture : undefined;
    if (typeof said !== 'string') return sendJson(res, 400, { error: 'picture must be a path' });
    const file = listedPicture(config, readDetails(), said);
    if (!file) return sendJson(res, 404, { error: 'not found' });
    if (!isOpenable(file)) return sendJson(res, 415, { error: 'this picture is not opened on the machine' });
    if (!await openInViewer(file, { opener: PICTURE_OPENER })) return sendJson(res, 500, { error: 'could not open' });
    sendJson(res, 200, { ok: true });
  });
};

// POST /api/report/send {title, body}: the report the owner has just read in the window, sent as a GitHub issue with the owner's own gh
// (lib/report-send.js, decision-464). The same proofs as a click (withJsonBody); the repository is fixed in the library, never sent.
// The answer: 200 { url } of the new issue, or 409 { reason } the page has words for (gh missing, not signed in ...).
const handleReportSend = (req, res) => {
  if (REPLAY) return sendJson(res, 403, { error: 'forbidden' });
  withJsonBody(req, res, async (body) => {
    const sent = await sendReport(body && typeof body === 'object' && !Array.isArray(body) ? { title: body.title, body: body.body } : {});
    if (sent.ok) return sendJson(res, 200, { url: sent.url });
    sendJson(res, sent.reason === 'invalid' || sent.reason === 'secret' ? 400 : 409, { reason: sent.reason });
  });
};

function sendPage(res, file, csp = '') {
  fs.readFile(file, (err, buf) => {
    if (err) return sendJson(res, 500, { error: 'page unavailable' });
    // read before any header is written: a missing dictionary is a 500, not a second writeHead that ends the server
    let dictionary = '';
    try { dictionary = fs.readFileSync(I18N_FILE, 'utf8'); } catch { return sendJson(res, 500, { error: 'page unavailable' }); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Set-Cookie': PAGE_COOKIES, ...(csp ? { 'Content-Security-Policy': csp } : {}) });
    res.end(fillPage(buf, dictionary));
  });
}

// The diagnostics text of a problem report (lib/diagnostics.js): read-only, built when it is asked for.
const PLAN_WAIT_MS = 3000;
const planNow = async () => {
  try { return await Promise.race([scheduler.current(), new Promise((resolve) => setTimeout(resolve, PLAN_WAIT_MS, null).unref())]); } catch { return null; }
};
// The words this project is known by: they are taken out of the error messages.
const projectWords = (state, agents) => [
  ...refsCache.tips.keys(), ...config.remoteHosts,
  ...Object.values(agents).filter((a) => a && typeof a === 'object').flatMap((a) => [a.id, a.note, a.step, ...(Array.isArray(a.worktrees) ? a.worktrees : [])]),
  ...(state ? [...state.workers.map((w) => w.name), ...[...state.tasks, ...state.archivedTasks, ...state.decisions, ...state.userActions, ...state.suggestions].flatMap((item) => [item.title, item.id])] : []),
];
const handleDiagnostics = async (res) => {
  const plan = await planNow();
  const state = snapshot && snapshot.state;
  const agents = readJson(path.join(STATE_DIR, 'agents.json'));
  sendJson(res, 200, { text: diagnosticsText({
    config: { root: config.root, stateDir: STATE_DIR, name: config.name }, about: ABOUT, uptimeMs: process.uptime() * 1000, plan, agents, buildFailure,
    state: state && { ...state, machine: machineCache || state.machine }, names: projectWords(state, agents),
  }) });
};

// Only where no process is stopped from outside (lib/stop-request.js). The answer goes out first; a caller that keeps the line open is not waited for.
const handleStop = (req, res, query) => {
  const isToken = (sent) => tokenMatches(req) && sameToken(sent);
  const refusal = stopRequestRefusal({ method: req.method, headers: req.headers, pid: new URLSearchParams(query).get('pid') }, { isToken, isTokenPrivate: tokenIsPrivate });
  if (refusal) return sendJson(res, refusal.status, { error: refusal.error });
  console.log(`${new Date().toISOString()} asked to stop, with this project's token`);
  res.setHeader('Connection', 'close');
  req.socket.once('close', () => shutdown('a stop request'));
  setTimeout(() => shutdown('a stop request'), 500);
  return sendJson(res, 200, { stopping: true, pid: process.pid });
};

const route = (req, res) => {
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) return sendJson(res, 403, { error: 'forbidden host' });
  const [pathname, query = ''] = String(req.url || '').split('#')[0].split('?');
  // Which project answers on this port: `start` asks before it trusts a port that is already in use.
  if (pathname === '/api/whoami') return sendJson(res, 200, { project: config.name, root: config.root, port: PORT, pid: process.pid, pidSpace: pidSpace(), version: ABOUT.version, codeDir: __dirname, ...(pageProblem ? { pageError: pageProblem.message, pageErrorSince: pageProblem.since } : {}), ...(buildFailure ? { buildError: buildFailure.message, failingSince: buildFailure.since, hint: buildFailureHint() } : {}) });
  if (config.pages.map && (pathname === '/map' || pathname === '/api/map/points' || pathname === '/api/map/area')) return handleMapRoute(req, res, pathname);
  if (pathname === '/api/action') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
    return handleAction(req, res);
  }
  if (pathname === '/api/picture/open') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
    return handlePictureOpen(req, res);
  }
  if (pathname === '/api/report/send') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
    return handleReportSend(req, res);
  }
  if (pathname === STOP_PATH && stopRefusal()) return handleStop(req, res, query);
  if (pathname === '/api/credit' || pathname.startsWith('/api/credit/')) return handleCredit(req, res, pathname.slice('/api/credit/'.length));
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
  // another site can start these from the owner's browser, over and over, and many of them rebuild or run a pass; the browser says so
  if (pathname.startsWith('/api/') && req.headers['sec-fetch-site'] === 'cross-site') return sendJson(res, 403, { error: 'forbidden' });
  if (pathname === '/api/picture') return handlePicture(req, res, query);
  if (pathname === '/api/requests/issued') return handleIssued(res, query);
  if (pathname.startsWith('/api/item/')) return handleItem(res, pathname.slice('/api/item/'.length), query).catch(() => sendJson(res, 500, { error: 'internal error' }));
  if (pathname === '/api/gates') {
    try { { const n = Math.floor(Number(new URLSearchParams(query).get('limit'))); return sendJson(res, 200, gateLive.snapshot((machineCache && machineCache.gateIds) || [], n > 0 ? Math.min(n, 60) : undefined)); } }
    catch (e) { console.error('gates failed', e && e.message); return sendJson(res, 500, { error: 'gates unavailable' }); }
  }
  if (pathname === '/api/feed') {
    const q = new URLSearchParams(query);
    const limit = Math.min(FEED_OLDER_MAX, Math.max(1, Math.floor(Number(q.get('limit')) || FEED_OLDER_MAX)));
    const before = q.get('before');
    if (before) return sendJson(res, 200, { items: readFeedBefore(before, q.get('id') || '', limit), total: feedTotal, before });
    // skip=<n> stays for any caller that pages by count
    const skip = Math.max(0, Math.floor(Number(q.get('skip')) || 0));
    const items = readFeed(skip, limit);
    return sendJson(res, 200, { items, total: feedTotal, skip });
  }
  if (pathname === '/api/diagnostics') return handleDiagnostics(res).catch((e) => { console.error('diagnostics failed', e && e.message); sendJson(res, 500, { error: 'diagnostics unavailable' }); });
  if (pathname === '/api/schedule') {
    const fresh = new URLSearchParams(query).get('fresh') === '1';
    return scheduler.current({ fresh }).then((plan) => sendJson(res, 200, plan), (e) => { console.error('schedule failed', e && e.message); sendJson(res, 500, { error: 'schedule unavailable' }); });
  }
  // the Stop hook's facts (lib/idle-stop.js): the same list as /api/schedule/next, as fields; root: the hook asks only its own project's monitor
  if (pathname === '/api/schedule/stop-facts') {
    return scheduler.stopFacts().then((facts) => sendJson(res, 200, { root: config.root, ...facts, staleWaits: workWatch ? workWatch.staleWaits() : [] }), (e) => { console.error('schedule for the Stop hook failed', e && e.message); sendJson(res, 500, { error: 'schedule unavailable' }); });
  }
  // a pass now over what the files say now, asked before a ready task is said (lib/ready-told.js); one real pass in READY_PASS_GAP_MS
  if (pathname === '/api/schedule/ready-pass') {
    return readyPass().then((plan) => sendJson(res, 200, { at: plan.at }), (e) => { console.error('schedule failed', e && e.message); sendJson(res, 500, { error: 'schedule unavailable' }); });
  }
  // the work's events after a seq, the server's own copies (watch-buttons.js); fresh=1: a pass first
  if (pathname === '/api/work/events') {
    if (!workWatch) return sendJson(res, 200, { seq: 0, events: [], now: '', off: true });
    const q = new URLSearchParams(query);
    return workWatch.eventsAfter(Math.max(0, Math.floor(Number(q.get('after')) || 0)), { fresh: q.get('fresh') === '1' }).then((answer) => sendJson(res, 200, { ...answer, off: !config.workWake.enabled }), (e) => { console.error('work events failed', e && e.message); sendJson(res, 500, { error: 'work events unavailable' }); });
  }
  // does a gate or batch hold or queue this task now (wait.js --on checks asks before it writes)
  if (pathname === '/api/work/holds') {
    const task = String(new URLSearchParams(query).get('task') || '').toUpperCase();
    if (!/^TASK-\d+(?:\.\d+)*$/.test(task)) return sendJson(res, 400, { error: 'task must be TASK-n' });
    if (!workWatch) return sendJson(res, 200, { holds: true, why: 'this server does not watch the work' });
    return workWatch.holds(task).then((answer) => sendJson(res, 200, { root: config.root, ...answer }), (e) => { console.error('work holds failed', e && e.message); sendJson(res, 500, { error: 'unavailable' }); });
  }
  if (pathname === '/api/schedule/next') {
    return scheduler.next().then((list) => sendJson(res, 200, { ...list, ...(workWatch && workWatch.leftOut().length ? { leftOut: workWatch.leftOut() } : {}) }), (e) => { console.error('schedule for the coordinator failed', e && e.message); sendJson(res, 500, { error: 'schedule unavailable' }); });
  }
  // Removed with the learning and the comparison: a page or client of an older version gets a plain answer, not a failure.
  if (REMOVED_ENDPOINTS.has(pathname)) return sendJson(res, 410, { error: 'removed', message: 'This endpoint was removed. GET /api/schedule gives what can start now, what waits, and the expected finish.' });
  if (pathname === '/api/state') {
    const since = new URLSearchParams(query).get('since') || '';
    return backlogChangedSinceSnapshot()
      .then((changed) => (!snapshot ? rebuild() : changed ? rebuildFresh() : null))
      .catch((e) => console.error('backlog freshness check failed', e && e.message))
      .then(() => sendState(res, since, req.headers['accept-encoding']));
  }
  if (pathname !== '/' && pathname !== '/index.html') return sendJson(res, 404, { error: 'not found' });
  return sendMainPage(res, PAGE_CSP); // MONITOR_INDEX: preview another page file on a test port
};

const serve = () => http.createServer((req, res) => {
  try { Promise.resolve(route(req, res)).catch((e) => { console.error('request failed', e && e.message); if (!res.headersSent) sendJson(res, 500, { error: 'internal error' }); }); }
  catch (e) { console.error('request failed', e && e.message); if (!res.headersSent) sendJson(res, 500, { error: 'internal error' }); }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`monitor for ${named(config.name, 80)} on http://127.0.0.1:${PORT} (state: ${shownPath(STATE_DIR)})`);
  credit.begin();
  // the machine lock's file (lib/machine-lock.js), made here, outside any command sandbox: a gate in a sandbox can take the lock on a
  // file that exists, but cannot create it. Only made, never locked: a probe would take the lock for a moment and make a gate's poll miss.
  // Only in an AgentDesk folder that is there already: the start writes no ~/.agentdesk of its own.
  require('./lib/machine-lock').ensureFile();
  // the project's gate counter starts at 0 today when it has not started yet (lib/gate-tally.js); a replay or a reader writes nothing
  if (!process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY && !reader.isReader) try { startGateTally(STATE_DIR); } catch (e) { console.error('gate counter start failed', e && e.message); }
  refreshMachine().then(() => rebuild()).then(scheduleSafety).then(sweepCopies).then(sweepWorktrees);
  setInterval(refreshMachine, MACHINE_REFRESH_MS).unref?.();
  ensureWatchers();
  runAgentsArchive();
  runEndedAgentsSweep();
  setInterval(runEndedAgentsSweep, ENDED_AGENTS_SWEEP_MS).unref?.();
  setInterval(runAgentsArchive, 6 * 60 * 60 * 1000).unref?.();
  janitorRuns?.start();
  beginUsage();
  // once now too, for steps whose handover was closed before the card said so
  if (!process.env.MONITOR_STATE_DIR && !process.env.MONITOR_REPLAY) try { closeHandledSteps(STATE_DIR); } catch (e) { console.error('could not close handed-over steps', e && e.message); }
  setTimeout(runStateArchive, 60 * 1000).unref?.();
  setInterval(runStateArchive, 6 * 60 * 60 * 1000).unref?.();
  scheduler.start();
  if (health) setInterval(runHealth, HEALTH_EVERY_MS).unref?.();
  startAutoGate();
  workWatch?.begin();
  // the folders of credit runs that a killed server of this state folder left (not in tests, which run against the machine's own temp folder)
  if (WRITES_ENABLED && !process.env.AGENTDESK_KEEP_TEMP) setTimeout(() => removeLeftovers({ stateDir: STATE_DIR }).then((n) => n && console.log(`removed ${n} old folders of credit runs from the temp folder`)), 2000).unref?.();
  if (netProbe && !netFake) netProbe.start();
});
// A dated line in server.log for every stop by a signal (`control.js stop` sends SIGTERM): one that came from a test with the wrong
// config stopped the owner's monitor with no word in the log, and its cause took an hour to find (TASK-599). SIGHUP ends the server
// as before, now with the line. Written before anything else: a stop that hangs still leaves it. Also asked for by handleStop, where no
// process is stopped from outside (Windows).
const shutdown = (signal) => {
  console.error(`${new Date().toISOString()} monitor server stopped by ${signal} (pid ${process.pid}, port ${PORT}, up ${Math.round(process.uptime())}s)`);
  stopAll(); netProbe && netProbe.stop(); scheduler.stop(); process.exit(0);
};
const ownProcess = () => {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => shutdown(signal));
  process.on('unhandledRejection', (e) => console.error('unhandled', e && e.message));
  // Nothing restarts this server: at least leave a dated line saying why it ended (the SessionStart hook tells the coordinator it is down).
  process.on('uncaughtException', (e) => {
    console.error(`${new Date().toISOString()} monitor server stopped by an uncaught error: ${(e && e.stack) || e}`);
    process.exit(e && e.code === 'EADDRINUSE' && e.syscall === 'listen' ? 3 : 1); // 3: another program holds the port
  });
};
// The credit host only reads with this file (lib/reader-mode.js); what it needs it got from makeCredit above.
if (!reader.isReader) { serve(); ownProcess(); }
