// The pure text helpers of the hook recorder (hooks/record-agent.js): task ids, roles, the model and the worktrees a brief names,
// an agent's record id, and the row-key line in its prompt. They read and write no files.
const path = require('path');
const { cliCommand } = require('./cli-command');
const { modelNameOf } = require('./model-name');
const WORDS = require('./i18n-safe').match; // role words, in either language

const TASK_REF = /\b(TASK-\d+(?:\.\d+)*|DRAFT-\d+|decision-\d+)\b/i;

// Briefs and descriptions can hold a run of 100,000 spaces or newlines. A pattern below that starts with a repeated class has a
// (?<!…) before it: it starts only where a run starts, not again at each character of it.
const firstLine = (text) => String(text || '').split('\n').find((line) => line.trim()) || '';
const clip = (text, max) => { const chars = [...String(text || '').trim()]; return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join(''); };

const normalRef = (ref) => (/^decision/i.test(ref) ? ref.toLowerCase() : ref.toUpperCase());
const refIn = (text) => { const found = TASK_REF.exec(String(text || '')); return found ? normalRef(found[1]) : ''; };
// A brief names its task on a line that starts with "Task:" ("Task: TASK-12", any case, optionally bulleted or bold). An id
// mentioned anywhere else in the prompt, as context ("TASK-1 is Done, so…"), binds nothing.
const EXPLICIT_TASK_LINE = /^(?:[^\S\r\n\u2028\u2029]|[>*_-])*task[\s*_]*:[\s*_`]*(TASK-\d+(?:\.\d+)*|DRAFT-\d+|decision-\d+)\b/im;
const explicitTaskOf = (prompt) => { const found = EXPLICIT_TASK_LINE.exec(String(prompt || '')); return found ? normalRef(found[1]) : ''; };
// The task an agent works on: the id in its description, else an explicit "Task: TASK-n" line at the top of its prompt.
// (Before 0.2.1 the first id anywhere in the prompt counted, and an agent briefed with "TASK-1 is Done" took over TASK-1's row.)
const taskRefOf = (description, prompt) => refIn(description) || explicitTaskOf(prompt);

// The role of a run. (0.2.42) A role word anywhere in the description used to decide it: "TASK-12 fix the review findings" became a
// reviewer and "build the plan page" a planner. Now, in this order: the coordinator's tag ([review], [plan], [exec], [research];
// saveLaunch takes it out of the note), else a role word that opens the description once its task id is set aside ("TASK-12
// review the diff", "Review TASK-12"; an Arabic article or "re-" before it is allowed), else the agent type ("code-reviewer",
// "Plan", "Explore"), else executor.
const ROLE_ORDER = ['reviewer', 'planner', 'researcher'];
// one id, or the list of them ("TASK-10, TASK-11 and TASK-12 review the diffs")
const LEADING_TASKS = /^\s*(?:(?:(?:TASK|DRAFT)-\d+|decision-\d+)\b[\s:.,;\u060c\u2014\u2013&+/-]*(?:(?:and\s+|\u0648\s*)(?=TASK-\d))?)+/i;
const LEAD_PREFIX = /^(?:\u0627\u0644|re-?)?/i; // the Arabic article, written escaped: no Arabic outside the dictionary
const opensWith = (pattern, text) => {
  const found = pattern.exec(text);
  return Boolean(found) && (found.index === 0 || found.index === LEAD_PREFIX.exec(text)[0].length);
};
// A role word as a noun near the start also counts ("TASK-5 code review", "Security review of TASK-3", "second review pass"),
// unless a word that does work comes before it: "fix the review findings" stays an executor (0.2.42).
const DOING_WORDS = /^(?:fix|fixes|fixing|address|apply|handle|implement|build|write|update|resolve|act|do|make|add|merge|repair|create|change|improve|remove|rename|redesign|simplify|finish|prepare)$/i;
const nearStart = (pattern, lead) => {
  const words = lead.split(/\s+/);
  for (let i = 0; i < Math.min(words.length, 3); i += 1) {
    if (DOING_WORDS.test(words[i].replace(/[^\w-]/g, ''))) return false;
    if (opensWith(pattern, words.slice(i).join(' '))) return true; // the rest from this word, so the role words' own exceptions hold
  }
  return false;
};
// A check, a scan or an evaluation builds nothing, so it is recorded as research (it moves no task). These words also name things to
// build, so they count only where they are the work: as the opening verb ("check the release notes"), or as a noun with its object
// ("use check of 1.2 on screen", also "security and hygiene review of 1.2"), with no word that does work or places it elsewhere
// before the noun ("page for the review of orders"), and not when a fix follows ("check and fix the sign-in").
const PLACING_WORDS = /^(?:for|to|in|on|with|after|before|from|of|by)$/i;
const isNounOfWork = (pattern, lead) => {
  const found = pattern.exec(lead);
  return Boolean(found) && !found[1].split(/\s+/).some((word) => DOING_WORDS.test(word) || PLACING_WORDS.test(word));
};
const checkRoleOf = (lead) => {
  if (WORDS.thenBuilds.test(lead)) return '';
  if (isNounOfWork(WORDS.reviewOf, lead)) return 'reviewer';
  return WORDS.checkVerb.test(lead) || isNounOfWork(WORDS.checkOf, lead) ? 'researcher' : '';
};
// The coordinator's label at the end ("... (agent: review)", in either language) counts first: a review, plan or research word that
// opens it gives that role, one followed by a fix ("research and fix") is an executor; any other label leaves the rules below.
const labelRoleOf = (description) => {
  const label = WORDS.agentLabel.exec(String(description || ''));
  if (!label) return '';
  if (WORDS.thenBuilds.test(` ${label[1]}`)) return 'executor';
  return ROLE_ORDER.find((role) => opensWith(WORDS[role], label[1].trim())) || '';
};
const roleOf = (agentType, description) => {
  const lead = String(description || '').replace(LEADING_TASKS, '').trim();
  return labelRoleOf(description)
    || ROLE_ORDER.find((role) => opensWith(WORDS[role], lead))
    || ROLE_ORDER.find((role) => nearStart(WORDS[role], lead))
    || checkRoleOf(lead)
    || ROLE_ORDER.find((role) => WORDS[role].test(String(agentType || '')))
    || 'executor';
};

// "[review]" (or [reviewer], [plan], [exec], [research], any case) in the description: the role the coordinator gives the run.
const ROLE_TAG = /(?<!\s)\s*\[(review(?:er)?|plan(?:ner)?|exec(?:utor)?|research(?:er)?)\]/i;
const TAGGED_ROLES = { review: 'reviewer', plan: 'planner', exec: 'executor', research: 'researcher' };
const KNOWN_ROLES = ['executor', ...ROLE_ORDER];
const roleTagOf = (description) => {
  const text = String(description || '');
  const found = text.match(ROLE_TAG);
  if (!found) return { description: text, role: '' };
  const word = found[1].toLowerCase().replace(/(?:er|ner|utor)$/, '');
  return { description: text.replace(ROLE_TAG, ' ').replace(/\s+/g, ' ').trim(), role: TAGGED_ROLES[word] };
};

// The model a call asks for by name, '' when it names none: the agent's first event then says what it runs on. The event's own `model` is
// never taken: it is the session's, and an agent type can set another. A fork ignores the model it is given.
const FORK_TYPE = 'fork';
const askedModelOf = (input) => (String(input.subagent_type || '') === FORK_TYPE ? '' : modelNameOf(input.model));

// The worktrees a brief names: paths that sit in the project's worktrees folder ("worktrees/changelog", or the same as a
// full path, or a file inside it). The folder need not exist yet: a brief often tells the agent to create it. Only folder
// names are kept. The server uses them to fold such a worktree into its agent's row; without them a worktree whose name
// holds no task id showed as a second, model-less "working" row next to the agent that was editing it.
// On Windows a path also has \ and a drive, and Git Bash writes C:\x as /c/x.
const IS_WINDOWS = path.sep === '\\';
const PATH_IN_TEXT = IS_WINDOWS ? /(?<![\w.~@+\/\\-])(?:[a-z]:)?[\w.~@+\/\\-]*[\/\\][\w.~@+\/\\-]+/gi : /(?<![\w.~@+\/-])[\w.~@+\/-]*\/[\w.~@+\/-]+/g;
const withDrive = (token) => (IS_WINDOWS ? token.replace(/^\/([a-z])\//i, '$1:/') : token);
const MAX_WORKTREES = 8;
const worktreesNamedIn = (config, event, ...texts) => {
  const names = new Set();
  const bases = [...new Set([config.root, config.repo, event.cwd].filter(Boolean))];
  for (const text of texts) {
    for (const found of String(text || '').match(PATH_IN_TEXT) || []) {
      const token = withDrive(found.replace(/(?<![.\/])[.\/]+$/, ''));
      for (const base of bases) {
        const inside = path.relative(config.worktreesDir, path.resolve(base, token));
        if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue;
        names.add(inside.split(path.sep)[0]);
      }
    }
  }
  return [...names].slice(0, MAX_WORKTREES);
};

// Key in agents.json: readable, stable for the agent's whole life, unique through the harness id.
// The suffix is the start of the harness id: 6 characters, or as many more as it takes when another agent's row already has
// that key (two ids that begin alike once overwrote each other's row).
const ID_SUFFIX_LENGTH = 6;
const recordIdOf = (role, task, agentType, agentId, agents = {}) => {
  const subject = (task || agentType || 'agent').toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
  const prefix = { executor: 'exec', reviewer: 'review', planner: 'plan', researcher: 'research' }[role];
  const harnessId = String(agentId).replace(/[^\w]/g, '');
  const stem = `${prefix}-${subject}`.slice(0, 40);
  const takenByAnother = (id) => Boolean(agents[id]) && agents[id].agentId !== agentId;
  for (let length = ID_SUFFIX_LENGTH; length <= harnessId.length; length++) {
    const id = `${stem}-${harnessId.slice(0, length)}`;
    if (!takenByAnother(id)) return id;
  }
  let id = `${stem}-${harnessId}`;
  for (let n = 2; takenByAnother(id); n++) id = `${stem}-${harnessId}-${n}`;
  return id;
};

// (0.2.43) The row key: a short, stable name for one launch, made from its tool_use_id at PreToolUse and kept on the agent's row
// (rowKey). The agent is told it in one line added to the end of its prompt, and gives it back with its progress
// (monitor_progress row, agent.js --row): it finds exactly that row, where a task id or words of the note can find another
// agent's row when two agents work on one task. The harness id is not known yet when the prompt is sent, so it cannot be used.
// In auto mode the prompt stays as Claude wrote it: Claude Code can refuse a call that a hook changed after auto mode reviewed it, and the
// calls after it in the same answer. The launch is marked keyAtStart, and the agent is told a key when it starts (startKeyNote): the one
// made from its own id (agentKeyOf), because the start does not say which launch it belongs to.
const ROW_KEY_LINES = /(?:^|(?<!\n)\n+)AgentDesk row key: \S+[^\n]*(?=\n|$)/g;
const rowKeyIn = (prompt) => ([...String(prompt || '').matchAll(/^AgentDesk row key: (r-[0-9a-f]{8})\b/gm)].pop() || [])[1] || '';
// The same line carries the temp-folder rule to every agent (TASK-472); on one line, so a relaunch replaces it too.
const TEMP_RULE = 'Temp files: only in a folder of your own named after your task, by its full path; never $TMPDIR or /tmp itself (other sessions share them), and never run a file you find there.';
const rowKeyLine = (key) => `AgentDesk row key: ${key} (report progress with monitor_progress row: "${key}", or ${cliCommand(`agent --row ${key} --progress N --step "..."`)}). ${TEMP_RULE}`;
// The launch's input with that line at the end of the prompt (a line left by an earlier launch of the same brief is replaced).
// updatedInput replaces the whole input, so every other field is kept as it came.
const withRowKey = (input, key) => ({ ...input, prompt: `${String(input.prompt || '').replace(ROW_KEY_LINES, '')}\n\n${rowKeyLine(key)}` });

module.exports = {
  firstLine,
  clip,
  refIn,
  taskRefOf,
  roleOf,
  KNOWN_ROLES,
  roleTagOf,
  FORK_TYPE,
  askedModelOf,
  worktreesNamedIn,
  recordIdOf,
  rowKeyIn,
  rowKeyLine,
  withRowKey,
};
