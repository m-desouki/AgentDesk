// The language the coordinator replies in (TASK-566): the monitor's own, "language" in .claude/monitor.json (ar or en; anything else is
// en, as on the page). The coordinator session is told it with its role lines at every session start (also after a compaction or a
// resume), at every owner prompt and in the summary of a compaction (hooks/record-agent.js, hooks/session-guard.js). Core terms stay as
// they are in either language: gate, deploy, commit, merge, push, TASK-n, file names, commands, model names and code.
//
// The Stop check (offLanguage): the last message of the turn is read, with what is not prose taken out first: code blocks, inline code,
// links, paths, file names, ids (TASK-12, decision-7, #12, a commit's sha), names written as code (camelCase, snake_case, dotted, with
// digits, hyphenated like session-guard), quoted words («…», “…”, "…", someone else's words) and the core terms below. Of the Arabic and
// Latin letters left, fewer than a fifth, and fewer than 10, in the monitor's language: the turn is held once, asking for the same answer rewritten. Never
// for fewer than MIN_LETTERS letters left (a short line, or one that is only code and ids), never at a Stop that already goes on because
// of a Stop hook, never in a turn that is only /agentdesk:status or stop. A miss costs one English reply; a false hold costs the owner a
// repeated answer, so every doubt goes to silence. "replyLanguage": false turns all of it off.
// The language is the one in monitor.json, not the switch each viewer has on the page.
const i18n = require('../i18n');
const { roleText } = require('./coordinator-role');

// Measured on real coordinator replies: every English reply had no Arabic
// letter at all once code and ids were out, while an Arabic reply full of English names, titles and test names can fall well under half.
// A fifth keeps those silent and still holds a reply written in the other language. 30 letters: a short Arabic line with a few English
// terms left in it is never judged; the cost is a short English line (one of the 7 measured had 27 letters) that is let through.
const MIN_LETTERS = 30;
const MIN_SHARE = 0.2;
// And only with fewer than 10 prose letters of the monitor's language: a gate failure reported in Arabic around a long English error is
// never held. Every English reply measured had none at all.
const MAX_OWN_LETTERS = 10;

const NAMES = { ar: 'Arabic', en: 'English' };
const LINE_HEAD = 'AgentDesk reply language:';
const CORE_TERMS_TEXT = 'gate, deploy, commit, merge, push, TASK-n, file names, commands, model names and code';
// The same rule in Arabic, added for an Arabic monitor (the words are in the dictionary, monitor/i18n.js).
const ARABIC_NOTE = i18n.translate('ar', 'replyLanguage.note');

const languageOf = (config) => i18n.normalize(config && config.language);
const isOn = (config) => !(config && config.replyLanguage && config.replyLanguage.enabled === false);

// The line given with the role lines.
const languageLine = (language) => {
  const name = NAMES[language] || NAMES.en;
  return `${LINE_HEAD} ${name}, the monitor's language ("language" in .claude/monitor.json). Write every message the owner reads in ${name}, also the short lines before and between tool calls; keep core terms as they are: ${CORE_TERMS_TEXT}.${language === 'ar' ? ` ${ARABIC_NOTE}` : ''}`;
};

// The role lines with the language line right under them, as the coordinator session gets them at a start and at a prompt.
const roleWithLanguage = (config) => (isOn(config) ? `${roleText()}\n${languageLine(languageOf(config))}` : roleText());
// Added to the instructions of a compaction's summary, after the role lines.
const compactLanguageNote = (config) => (isOn(config) ? `\nKeep this line too, word for word, right under them:\n${languageLine(languageOf(config))}` : '');

// Core terms that stay in English inside an Arabic reply. Whole words, any case; a plural or -ed/-ing form counts too.
const CORE_TERMS = [
  'gate', 'gates', 'deploy', 'deployed', 'deploys', 'deployment', 'commit', 'commits', 'committed', 'merge', 'merged', 'merges', 'push', 'pushed',
  'rebase', 'branch', 'branches', 'worktree', 'worktrees', 'checkout', 'stash', 'diff', 'main', 'origin', 'remote', 'tag', 'release', 'hotfix',
  'review', 'reviewer', 'reviewers', 'verdict', 'builder', 'executor', 'janitor', 'agent', 'agents', 'subagent', 'subagents', 'hook', 'hooks',
  'task', 'tasks', 'card', 'cards', 'decision', 'feed', 'backlog', 'monitor', 'watcher', 'session', 'sessions', 'prompt', 'context', 'compact',
  'compaction', 'token', 'tokens', 'effort', 'model', 'models', 'opus', 'sonnet', 'haiku', 'fable', 'claude', 'anthropic', 'agentdesk', 'console',
  'credit', 'plugin', 'skill', 'skills', 'sandbox', 'server', 'mac', 'linux', 'lane', 'fast', 'full', 'test', 'tests', 'fixture', 'fixtures',
  'pass', 'passed', 'fail', 'failed', 'ok', 'pr', 'ci', 'api', 'mcp', 'cli', 'ui', 'json', 'yaml', 'html', 'css', 'node', 'npm', 'git', 'github',
  'bash', 'ssh', 'sha', 'url', 'id', 'ids', 'todo', 'done', 'in', 'progress', 'to', 'do', 'stop', 'start', 'status', 'block', 'blocked',
];
// An Arabic prefix written onto the term (waw or al- before "gate" or "Linux") does not hide it.
const CORE = new RegExp(`(?<![\\p{Script=Latin}\\p{N}_])(?:${CORE_TERMS.join('|')})(?![\\p{Script=Latin}\\p{N}_])`, 'giu');

// Order matters: code first (it may hold anything), then what holds slashes or dots, then words.
const NOT_PROSE = [
  /```[\s\S]*?(?:```|$)/g, // fenced code, also one left open at the end
  /~~~[\s\S]*?(?:~~~|$)/g,
  /`[^`\n]*`/g, // inline code
  /<[a-z][\w-]*(?:\s[^<>]*)?>[\s\S]*?<\/[a-z][\w-]*>/gi, // a tag with its body (<task-notification>…)
  /\S{200,}/g, // no word of prose is this long, and the patterns below take time by the square of it
  /\b[a-z][a-z\d+.-]*:\/\/\S+/gi, // links
  /\bwww\.\S+/gi,
  /[^\s«»“”"'()[\]{}<>,;]*[/\\][^\s«»“”"'()[\]{}<>,;]*/g, // paths and anything with a slash
  /«[^»\n]{0,400}»/g, // quoted words: someone else's
  /“[^”\n]{0,400}”/g,
  /"[^"\n]{0,400}"/g,
  /(?<![\p{Script=Latin}\p{N}])'[^'\n]{1,400}'(?![\p{Script=Latin}\p{N}])/gu, // 'single quotes', not the apostrophe of it's
  /\b(?:TASK|decision|action|task|r)-[\w-]+/g, // ids
  /#\d+/g,
  /\b[0-9a-f]{7,40}\b/g, // a commit's sha
  /[\p{L}\p{N}_-]*[_\p{N}.][\p{L}\p{N}_.-]*[\p{L}\p{N}_]/gu, // names with digits, underscores or dots (file.js, v0.2.3, max_turns)
  /\b\p{Ll}+\p{Lu}[\p{L}\p{N}]*/gu, // camelCase
  /\b[a-z]+(?:-[a-z]+)+\b/g, // hyphenated names (session-guard, record-agent)
  /\b\p{Lu}{2,}[\p{Lu}\p{N}]*\b/gu, // ACRONYMS
  /--?[a-z][\w-]*/gi, // command options
];

const prosePart = (message) => NOT_PROSE.reduce((text, pattern) => text.replace(pattern, ' '), String(message || '')).replace(CORE, ' ');

// How many letters of each script are left in the prose part.
const letterCounts = (message) => {
  const text = prosePart(message);
  return { arabic: (text.match(/\p{Script=Arabic}/gu) || []).filter((ch) => /\p{L}/u.test(ch)).length, latin: (text.match(/\p{Script=Latin}/gu) || []).length };
};

// True when the message should be rewritten: enough prose letters, and fewer than half of them in the monitor's language.
const offLanguage = (message, language) => {
  const { arabic, latin } = letterCounts(message);
  const total = arabic + latin;
  const own = language === 'ar' ? arabic : latin;
  if (total < MIN_LETTERS || own >= MAX_OWN_LETTERS) return false; // ten letters of its own language: the message is written in it
  return own / total < MIN_SHARE;
};

// The reason Stop gives.
const offLanguageText = (language) => {
  const name = NAMES[language] || NAMES.en;
  return `Your last message is not in ${name}, the monitor's language ("language" in .claude/monitor.json). Write the same answer again in ${name}, word for word in meaning, nothing added; keep core terms as they are (${CORE_TERMS_TEXT}).${language === 'ar' ? ` ${ARABIC_NOTE}` : ''}`;
};

module.exports = { MIN_LETTERS, MIN_SHARE, MAX_OWN_LETTERS, LINE_HEAD, languageOf, isOn, languageLine, roleWithLanguage, compactLanguageNote, letterCounts, offLanguage, offLanguageText, prosePart };
