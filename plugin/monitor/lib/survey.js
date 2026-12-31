// What a project already holds when the monitor is set up in it: open backlog tasks, unmerged branches, worktrees, uncommitted
// changes, stashes, and the open points of its plan files. Read-only and local: git is only asked, no remote is contacted, and
// only plan files (by name, inside the repository, not ignored by git) are opened. It decides nothing: the coordinator reads it
// and records the work (skill `coordinator`, "Taking over existing work").
// Every finding carries `evidence`, the text a task has to hold to cover it. `recordedIn` names the tasks that hold it already,
// which is what keeps a second run from recording anything twice. No dependencies.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { isBranchName } = require('./branch-name');
const { parseFrontmatter } = require('./frontmatter');
const { taskRefsOf, taskMergeOf, mergedBranchOf, taskIdOfBranch } = require('./task-refs');
const { isPutOnTip, undoneBy } = require('./merge-proof');
const { redact } = require('./redact');
const { leadsOutside } = require('./config');
const { readHead } = require('./project-file');
const { readFolderFile } = require('./project-file');
const { programPath } = require('./program-path');
const { safeArgs } = require('./credit-folder');
const { otherBacklog } = require('./checkouts');

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_DAYS = 30; // a branch without a commit for longer than this is an old one
const GIT_TIMEOUT_MS = 10000;
const GIT_MAX_BYTES = 32 * 1024 * 1024;
const MAX_RECENT_BRANCHES = 30;
const MAX_WORKTREES = 20;
const MAX_FILES_NAMED = 8;
const MAX_FILES_COMPARED = 500;
const MAX_STASHES = 5;
const MAX_MERGES = 1000;
const MAX_PLAN_FILES = 10;
const MAX_PLAN_CHARS = 256 * 1024;
const MAX_PLAN_POINTS = 40;
const MAX_TEXT = 140;
const PLAN_NAME = /^(?:to-?dos?|plans?|roadmap|tasks?|milestones?|next[-_ ]?steps?|hand-?off|progress)(?:[-_. ].*)?\.(?:md|markdown|txt)$|^todo$|[-_. ](?:todo|plan|roadmap)\.(?:md|markdown|txt)$/i;
const SKIPPED_FOLDER = /(?:^|\/)(?:node_modules|vendor|third_party|dist|build)\//;
const OPEN_POINT = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.+)$/;
const DONE_POINT = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]\s+/;
const OWN_FILES = new Set(['.claude/monitor.json', '.claude/launch.json']); // written by the setup itself
const TASK_MERGE = /^Merge (?:branch ')?(?:task\/)?TASK-(\d+(?:\.\d+)*)/i;

const flat = (text) => String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
// Masked first, cut after (clip): a secret cut in half is no longer recognised.
const oneLine = (text) => redact(flat(text), { prose: true });
const clip = (text, max = MAX_TEXT) => { const all = [...oneLine(text)]; return all.length > max ? `${all.slice(0, max - 1).join('')}…` : all.join(''); };

// '' when git fails. onFail: a question whose failure would read as "nothing there" says so in the answer instead.
// GIT_OPTIONAL_LOCKS=0: `status` must not write the index of a checkout somebody works in.
const git = (cwd, args, onFail = () => {}) => {
  try { return execFileSync(programPath('git'), args, { cwd, windowsHide: true, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BYTES, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trimEnd(); }
  catch { onFail(); return ''; }
};
// In a checkout. In the worktree of a run on Console credit git starts nothing that the run's files choose, or is not asked (lib/credit-folder.js).
const gitIn = (repo, checkout, args, onFail = () => {}) => {
  const safe = safeArgs(checkout, path.resolve(repo, git(repo, ['rev-parse', '--git-common-dir']) || '.git'), args);
  if (safe) return git(checkout, safe, onFail);
  onFail();
  return '';
};
const linesOf = (text) => text.split('\n').filter(Boolean);
const gitSays = (cwd, args) => { try { execFileSync(programPath('git'), args, { cwd, windowsHide: true, timeout: GIT_TIMEOUT_MS, stdio: 'ignore' }); return true; } catch { return false; } };

// The configured main branch, or the one the repository really has when that name does not exist in it.
const mainBranchOf = (repo, configured) => {
  const exists = (name) => Boolean(name) && gitSays(repo, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  const remoteHead = git(repo, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
  return [configured, 'main', 'master', remoteHead.replace(/^origin\//, ''), remoteHead, git(repo, ['branch', '--show-current'])].filter(isBranchName).find(exists) || '';
};

// ---- the backlog ---------------------------------------------------------------------------------------------------------
// words: the whole file as one line, for finding a piece of evidence in it, however it was quoted there. Only compared, never
// printed, so nothing is masked in it.
const plainWords = (text) => flat(String(text).replace(/[`\\]/g, '')).toLowerCase();
const readTasks = (backlogDir, failed) => {
  const dir = path.join(backlogDir, 'tasks');
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.md')); }
  catch (e) { if (e.code !== 'ENOENT') failed('the backlog tasks could not be read'); return []; }
  return names.map((name) => {
    let text = null;
    try { text = readFolderFile(dir, name); } catch { /* unreadable */ }
    if (text === null) return null;
    const meta = parseFrontmatter(text);
    const id = String(meta.id || '').toUpperCase();
    if (!id) return null;
    const created = String(meta.created_date || '');
    return { id, title: oneLine(meta.title), status: String(meta.status || ''), updated: String(meta.updated_date || created), created_date: created, ...taskRefsOf(text, meta), words: plainWords(text) };
  }).filter(Boolean).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
};

// As a whole: "feature/pay" is not named by a task that says "feature/payment" or "old/feature/pay".
const names = (words, wanted) => {
  const text = plainWords(wanted);
  for (let at = words.indexOf(text); at !== -1; at = words.indexOf(text, at + 1)) {
    const end = at + text.length;
    if (!/[\w/-]/.test(words.charAt(at - 1)) && !/^(?:[\w/-]|\.\w)/.test(words.slice(end, end + 2))) return true;
  }
  return false;
};
const branchNamesOf = (id) => [`task/${id}`, `task/${id.toLowerCase()}`, id, id.toLowerCase()];
const isTelling = (branch) => /[/_-]/.test(branch); // "search" alone is a word; "feature/search" is a branch
const covers = (task, evidence, branch) => names(task.words, evidence)
  || Boolean(branch) && (task.refBranch === branch || branchNamesOf(task.id).includes(branch) || (isTelling(branch) && names(task.words, branch)));
const covering = (tasks, evidence, { branch = '', openOnly = false } = {}) => tasks.filter((task) => !(openOnly && task.status === 'Done') && covers(task, evidence, branch)).map((task) => task.id);

// ---- branches ------------------------------------------------------------------------------------------------------------
// The branch's files read the same on main: it was squashed or rebased in, although git does not call it merged.
const isOnMain = (repo, main, tip) => {
  const files = git(repo, ['diff', '--name-only', '-z', `${main}...${tip}`]).split('\0').filter(Boolean);
  return files.length > 0 && files.length <= MAX_FILES_COMPARED && gitSays(repo, ['--literal-pathspecs', 'diff', '--quiet', main, tip, '--', ...files]);
};

const BRANCH_FORMAT = '%(refname)%09%(objectname)%09%(committerdate:iso-strict)%09%(authoremail)%09%(contents:subject)';
const readBranches = (repo, main, { now, tasks, failed }) => {
  if (!main) return { recent: [], old: [], othersOnRemote: 0 };
  const me = git(repo, ['config', 'user.email']).toLowerCase();
  const listed = git(repo, ['for-each-ref', '--sort=-committerdate', `--no-merged=${main}`, `--format=${BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes'], () => failed('the branches could not be listed'));
  const rows = linesOf(listed).map((line) => {
    const [ref, tip, date, email, ...subject] = line.split('\t');
    return { name: ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, ''), tip, date, remote: ref.startsWith('refs/remotes/'), mine: Boolean(me) && email.toLowerCase() === `<${me}>`, subject: subject.join(' ') };
  }).filter((row) => row.name !== main && !(row.remote && row.name === 'HEAD'));
  const local = new Set(linesOf(git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])));
  const remoteOnly = rows.filter((row) => row.remote && !local.has(row.name));
  // a branch only on the remote is somebody else's unless this user wrote its last commit: those are counted, not named
  const own = rows.filter((row) => !row.remote || (row.mine && remoteOnly.includes(row)));
  const isRecent = (row) => now - Date.parse(row.date) <= RECENT_DAYS * DAY_MS;
  const describe = (row) => {
    const evidence = `branch ${row.name}`;
    return { name: row.name, lastCommit: row.date.slice(0, 10), subject: clip(row.subject), ...(row.remote ? { onlyOnRemote: true } : {}), evidence, recordedIn: covering(tasks, evidence, { branch: row.name }) };
  };
  const recent = own.filter(isRecent);
  return {
    recent: recent.slice(0, MAX_RECENT_BRANCHES).map((row) => ({ ...describe(row), commits: Number(git(repo, ['rev-list', '--count', `${main}..${row.tip}`])) || 0, ...(isOnMain(repo, main, row.tip) ? { sameOnMain: true } : {}) })),
    ...(recent.length > MAX_RECENT_BRANCHES ? { recentNotListed: recent.length - MAX_RECENT_BRANCHES } : {}),
    old: own.filter((row) => !isRecent(row)).map(describe),
    othersOnRemote: remoteOnly.filter((row) => !row.mine).length,
  };
};

// ---- checkouts -----------------------------------------------------------------------------------------------------------
// The one line the setup adds to .gitignore (the file itself, when it made it) is not work under way.
const MONITOR_IGNORE = /^\s*\/?\.monitor\/?\s*$/;
const isOnlyMonitorIgnore = (repo, checkout) => {
  let now = null;
  try { now = readFolderFile(checkout, '.gitignore'); } catch { /* unreadable */ }
  if (now === null) return false;
  const lines = (text) => text.split('\n').map((line) => line.trimEnd()).filter(Boolean);
  const after = lines(now);
  const others = after.filter((line) => !MONITOR_IGNORE.test(line));
  const before = lines(gitIn(repo, checkout, ['show', 'HEAD:.gitignore']));
  if (before.some((line) => MONITOR_IGNORE.test(line))) return false; // committed already: a later edit of the file is the user's
  return others.length < after.length && others.join('\n') === before.join('\n');
};
// `status -z`: "XY path", and a rename is followed by its old path.
const changedFiles = (checkout, label, { repo, skip, failed }) => {
  const parts = gitIn(repo, checkout, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], () => failed(`git status gave no answer in ${label}`)).split('\0');
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    files.push(parts[i].slice(3));
    if (/^(?:[RC]|.[RC])/.test(parts[i])) i++;
  }
  return files.filter((file) => !skip(file) && !(file === '.gitignore' && isOnlyMonitorIgnore(repo, checkout)));
};
const changesOf = (checkout, label, context) => {
  const files = changedFiles(checkout, label, context);
  if (!files.length) return null;
  const evidence = `uncommitted changes in ${label}`;
  return { files: files.length, names: files.slice(0, MAX_FILES_NAMED).map((file) => clip(file)), evidence, recordedIn: covering(context.tasks, evidence, { openOnly: true }) };
};

// The linked worktrees that still exist: { dir, branch, label }. git names the main checkout first.
const linkedWorktrees = (repo) => git(repo, ['worktree', 'list', '--porcelain']).split('\n\n').filter(Boolean).slice(1).map((block) => {
  const field = (name) => (new RegExp(`^${name} (.*)$`, 'm').exec(block) || [])[1] || '';
  const dir = field('worktree');
  const relative = path.relative(fs.realpathSync(repo), dir).split(path.sep).join('/');
  return { dir, relative, label: relative.startsWith('..') ? path.basename(dir) : relative, branch: field('branch').replace(/^refs\/heads\//, '') };
}).filter((tree) => fs.existsSync(tree.dir));

const readWorktrees = (trees, context) => ({
  list: trees.slice(0, MAX_WORKTREES).map((tree) => {
    const evidence = `worktree ${tree.label}`;
    return { path: tree.label, branch: tree.branch || '(detached)', uncommitted: changesOf(tree.dir, evidence, context), evidence, recordedIn: covering(context.tasks, evidence, { branch: tree.branch }) };
  }),
  ...(trees.length > MAX_WORKTREES ? { notListed: trees.length - MAX_WORKTREES } : {}),
});

// ---- plan files ----------------------------------------------------------------------------------------------------------
const readPlan = (repo, file) => {
  const full = path.join(repo, file);
  try { return !fs.lstatSync(full).isFile() || leadsOutside(repo, full) ? null : readHead(full, MAX_PLAN_CHARS * 3).slice(0, MAX_PLAN_CHARS); } // no more than that is read: 3 bytes a character at most // never through a link
  catch { return null; }
};
// The files of a folder without git, a few levels deep. Dot folders, links and a repository of its own inside it are left out.
const MAX_DEPTH = 4;
const MAX_ENTRIES = 20000;
const filesWithoutGit = (repo) => {
  const files = [];
  const queue = [{ folder: '', depth: 0 }];
  let seen = 0;
  while (queue.length && seen < MAX_ENTRIES) {
    const { folder, depth } = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(path.join(repo, folder), { withFileTypes: true }); } catch { continue; }
    if (folder && entries.some((entry) => entry.name === '.git')) continue;
    seen += entries.length;
    for (const entry of entries) {
      const name = `${folder}${entry.name}`;
      if (entry.isFile()) files.push(name);
      else if (entry.isDirectory() && depth < MAX_DEPTH && !entry.name.startsWith('.') && !SKIPPED_FOLDER.test(`${name}/`)) queue.push({ folder: `${name}/`, depth: depth + 1 });
    }
  }
  return files;
};
// A repository that git cannot read (another owner, git not installed) is not one without git: what it ignores is unknown there.
const isInRepository = (dir) => { for (let at = path.resolve(dir); ; at = path.dirname(at)) { if (fs.existsSync(path.join(at, '.git'))) return true; if (path.dirname(at) === at) return false; } };
const filesOfGit = (repo, failed) => git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], () => failed('the plan files could not be looked for')).split('\0');

const readPlans = (repo, isGit, { tasks, skip, failed }) => {
  const known = isGit ? filesOfGit(repo, failed) : filesWithoutGit(repo);
  const files = [...new Set(known)].filter((file) => PLAN_NAME.test(path.posix.basename(file)) && !SKIPPED_FOLDER.test(file) && !skip(file))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  let room = MAX_PLAN_POINTS;
  const list = files.slice(0, MAX_PLAN_FILES).map((file) => {
    const text = readPlan(repo, file);
    if (text === null) return null;
    const lines = text.split('\n');
    const points = lines.flatMap((line, index) => { const open = OPEN_POINT.exec(line); return open ? [{ line: index + 1, text: clip(open[1]) }] : []; });
    const shown = points.slice(0, room).map((point) => { const evidence = `${file}: ${point.text}`; return { ...point, evidence, recordedIn: covering(tasks, evidence) }; });
    room -= shown.length;
    return { file: clip(file), lastCommit: isGit ? git(repo, ['--literal-pathspecs', 'log', '-1', '--format=%cs', '--', file]) : '', open: points.length, done: lines.filter((line) => DONE_POINT.test(line)).length, points: shown };
  }).filter(Boolean);
  return { list, ...(files.length > MAX_PLAN_FILES ? { notRead: files.length - MAX_PLAN_FILES } : {}) };
};

// ---- the backlog against git ---------------------------------------------------------------------------------------------
// Leading zeros go, per part; through Number() the whole id would lose digits (12.10 is not 12.1).
const plainNumber = (id) => id.replace(/(^|\.)0+(?=\d)/g, '$1');
const readMerges = (repo, main) => linesOf(git(repo, ['log', '--first-parent', '--merges', '-n', String(MAX_MERGES), '--format=%H%x09%P%x09%cI%x09%s', main, '--'])).map((line) => {
  const [sha, parents, date, ...rest] = line.split('\t');
  const subject = rest.join(' ');
  const task = TASK_MERGE.exec(subject);
  return { sha, tip: parents.split(' ')[1] || '', date, subject, backlogId: task ? `TASK-${plainNumber(task[1])}` : '' };
});
// The task numbers that commits of any ref name, apart from commits that touch only the backlog (the backlog tool's own).
const committedTasks = (repo, backlog) => {
  const paths = backlog && !backlog.startsWith('..') ? ['.', `:(exclude,top)${backlog}`] : [];
  const log = git(repo, ['log', '--all', '-i', '--grep=TASK-', '-n', String(MAX_MERGES), '--format=%B', '--', ...paths]);
  return new Set([...log.matchAll(/\bTASK-(\d+(?:\.\d+)*)/gi)].map((found) => `TASK-${found[1]}`));
};
const contradictionsOf = (repo, main, { tasks, branches, backlog }) => {
  if (!main || !tasks.length) return [];
  const isUndone = undoneBy(git(repo, ['log', main, '--topo-order', '-E', '--grep=^This reverts commit ', '--format=%H%x1f%B%x1e', '--']));
  const merges = readMerges(repo, main).map((merge) => ({ ...merge, undone: isUndone(merge.sha) || isUndone(merge.tip) }));
  const tips = new Map(linesOf(git(repo, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'])).map((line) => line.split(' ')));
  const unmerged = new Map([...branches.recent, ...branches.old].map((branch) => [branch.name, branch]));
  // A task In Progress that has no branch of its own, but names one merged branch somewhere in its text. A task that names several, or
  // also one that is not merged, says nothing clear. A merged branch no task names is not matched: like titles are not proof.
  const mergedNames = [...new Set(merges.map((merge) => mergedBranchOf(merge.subject)))].filter((name) => name && isTelling(name));
  const namedMergedBranch = (task) => {
    if (task.status !== 'In Progress' || [...unmerged.keys()].some((name) => isTelling(name) && names(task.words, name))) return '';
    const named = mergedNames.filter((name) => names(task.words, name));
    return named.length === 1 ? named[0] : '';
  };
  const committed = committedTasks(repo, backlog);
  const branchNames = [...new Set([...tips.keys(), ...unmerged.keys()])];
  const hasWork = (task) => committed.has(task.id)
    || Boolean(task.refCommit) && gitSays(repo, ['cat-file', '-e', `${task.refCommit}^{commit}`])
    || Boolean(task.refBranch) && branchNames.includes(task.refBranch)
    || branchNames.some((name) => taskIdOfBranch(name) === task.id || branchNamesOf(task.id).includes(name))
    || [...branchNames, ...mergedNames].some((name) => name !== main && isTelling(name) && names(task.words, name));
  const saysOf = (task) => {
    const branch = branchNamesOf(task.id).find((name) => tips.has(name)) || task.refBranch || namedMergedBranch(task);
    const open = unmerged.get(branch);
    if (open && !open.sameOnMain) return { Done: `branch ${branch} is not merged`, 'To Do': `branch ${branch} already has commits` }[task.status] || '';
    if (task.status === 'Done') return '';
    if (open) return `the changes of branch ${branch} are on the main branch already`;
    const tip = tips.get(branch) || '';
    const putOnTip = !!tip && merges.some((row) => row.tip === tip) && isPutOnTip({ reflog: git(repo, ['reflog', 'show', '--format=%H%x1f%gs', `refs/heads/${branch}`, '--']), branch, tip, main, upstreamOf: () => git(repo, ['for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`]).trim() });
    const merge = taskMergeOf({ id: task.id, branch, tip, refCommit: task.refCommit, merges, task, putOnTip });
    if (merge) return `merged into the main branch on ${merge.date.slice(0, 10)} (${merge.sha.slice(0, 7)})`;
    return task.status === 'In Progress' && !hasWork(task) ? 'no branch and no commit was found for it' : '';
  };
  return tasks.map((task) => ({ id: task.id, title: clip(task.title), status: task.status, git: saysOf(task) })).filter((row) => row.git);
};

// ---- the whole answer ----------------------------------------------------------------------------------------------------
const survey = (config, { now = Date.now() } = {}) => {
  const { repo } = config;
  const problems = [];
  const relative = (dir) => path.relative(repo, dir).split(path.sep).join('/');
  const inside = (file, folder) => Boolean(folder) && !folder.startsWith('..') && (file === folder || file.startsWith(`${folder}/`));
  const isGit = Boolean(git(repo, ['rev-parse', '--git-dir']));
  const main = isGit ? mainBranchOf(repo, config.mainBranch) : '';
  const trees = isGit ? linkedWorktrees(repo) : [];
  // the configured folder, or the one the page's server would name when that does not exist
  const elsewhere = otherBacklog(config, { empty: true });
  const backlogDir = elsewhere && !leadsOutside(config.root, elsewhere) ? elsewhere : config.backlogDir;
  const tasks = readTasks(backlogDir, (text) => problems.push(text));
  // the monitor's own files, the backlog's and the linked worktrees (each looked at by itself) are not uncommitted work
  const ownFolders = [relative(backlogDir), relative(config.stateDir), relative(config.archiveDir), ...trees.map((tree) => tree.relative)];
  const context = { repo, now, tasks, failed: (text) => problems.push(text), skip: (file) => OWN_FILES.has(file) || ownFolders.some((folder) => inside(file, folder)) };
  const branches = readBranches(repo, main, context);
  const open = tasks.filter((task) => task.status !== 'Done');
  return {
    git: isGit,
    commits: main ? Number(git(repo, ['rev-list', '--count', main])) || 0 : 0,
    mainBranch: main,
    ...(main && main !== config.mainBranch ? { configuredMainBranch: config.mainBranch } : {}),
    backlog: { present: fs.existsSync(backlogDir), open: open.map(({ id, title, status, updated }) => ({ id, title: clip(title), status, updated })), done: tasks.length - open.length },
    contradictions: contradictionsOf(repo, main, { tasks, branches, backlog: relative(backlogDir) }),
    branches,
    worktrees: readWorktrees(trees, context),
    uncommitted: isGit ? changesOf(repo, 'the main checkout', context) : null,
    stashes: linesOf(isGit ? git(repo, ['stash', 'list', '--format=%cs%x09%gs']) : '').slice(0, MAX_STASHES).map((line) => { const [date, ...text] = line.split('\t'); return { date, text: clip(text.join(' ')) }; }),
    plans: isGit || !isInRepository(repo) ? readPlans(repo, isGit, context) : { list: [] },
    ...(problems.length ? { problems } : {}),
  };
};

// How many findings of each kind, in words.
const countsOf = ({ backlog, branches, worktrees, uncommitted, stashes, plans }) => {
  const uncommittedFiles = [uncommitted, ...worktrees.list.map((tree) => tree.uncommitted)].reduce((sum, changes) => sum + (changes ? changes.files : 0), 0);
  return [
    [backlog.open.length, 'open backlog task', 'open backlog tasks'],
    [branches.recent.length + (branches.recentNotListed || 0) + branches.old.length, 'unmerged branch', 'unmerged branches'],
    [worktrees.list.length + (worktrees.notListed || 0), 'worktree', 'worktrees'],
    [uncommittedFiles, 'uncommitted file', 'uncommitted files'],
    [stashes.length, 'stash', 'stashes'],
    [plans.list.reduce((sum, plan) => sum + plan.open, 0), 'open point in plan files', 'open points in plan files'],
  ].filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
};

// One commit and nothing open is a project that has just begun.
const hasHistory = (facts) => facts.commits > 1 || facts.plans.list.length > 0 || Boolean(facts.problems) || countsOf(facts).length > 0;

module.exports = { survey, countsOf, hasHistory, RECENT_DAYS };
