// The tunable words of the owner-step check (lib/owner-steps.js): edit lists here, nothing else needs to change.
// Words are compared after normalizing (lowercase, Arabic marks and tatweel dropped, alef forms folded, apostrophes dropped).

// Imperative verbs that, as the first word of a line, ask the owner to do something. "جرب" is left out on purpose: it is a suggestion.
const STEP_VERBS = {
  ar: ['افتح', 'اختار', 'اختر', 'دوس', 'اضغط', 'راجع', 'شغل', 'اكتب', 'سيب', 'خلي', 'ادخل', 'فعل', 'اقفل', 'انسخ', 'الصق', 'امسح', 'احفظ', 'اضغطي', 'دوسي'],
  en: ['open', 'click', 'run', 'review', 'type', 'press', 'go', 'enable', 'disable', 'paste', 'copy', 'install', 'restart', 'keep', 'leave', 'save', 'set', 'tap', 'select', 'choose', 'enter', 'check'],
};

// Words that may come before the verb and are dropped first ("Please open …", "ثم افتح …").
const LEAD_IN_WORDS = ['please', 'now', 'then', 'next', 'first', 'finally', 'also', 'دلوقتي', 'ثم', 'بعدين', 'بعدها', 'اولا', 'اخيرا', 'كمان'];
// The same, several words long. After one of these the verb may be in the present form ("محتاج منك تفتح" = "افتح").
const LEAD_IN_PHRASES = ['you need to', 'you should', 'you must', 'you have to', 'من فضلك', 'لو سمحت', 'محتاج منك', 'مطلوب منك', 'عايزك', 'عاوزك', 'لازم', 'ياريت', 'يا ريت'];

// A line that starts with one of these is conditional or a suggestion, not a step ("لو احتجته افتحه", "ممكن تفتح ...", "جرب ...").
const CONDITION_WORDS = ['لو', 'اذا', 'لما', 'if', 'when', 'unless', 'once'];
const SUGGESTION_WORDS = ['جرب', 'جربي', 'ممكن', 'maybe', 'consider', 'optionally'];

// Past tense or the agent's own plan: the first word is one of these forms ("فتحت", "هفتح", "I opened", "I'll run").
const OWN_ACTION_WORDS = ['فتحت', 'شغلت', 'كتبت', 'راجعت', 'اخترت', 'ضغطت', 'دست', 'نفذت', 'جربت', 'هفتح', 'هشغل', 'هكتب', 'هراجع', 'هختار', 'هضغط', 'هدوس', 'i', 'ill', 'we', 'weve', 'ive', 'opened', 'ran', 'clicked', 'reviewed', 'typed'];

// Phrases (the first words of a line) that are not steps even though they start with a step verb ("خلي بالك" = "mind that").
const SKIP_PHRASES = ['خلي بالك', 'keep in mind'];

// When one of the TWO words after the verb is one of these, the line reports a state or result instead of asking for an action
// ("Check passed on all 40 tests", "شغل المراجعة خلص"). The pattern "من ... إلى" (from ... to) skips a line too.
const STATUS_WORDS = ['is', 'are', 'was', 'were', 'remain', 'remains', 'passed', 'passes', 'checked', 'fixed', 'dropped', 'finished', 'complete', 'done', 'works', 'removed', 'improved', 'updated', 'defaults', 'now', 'خلص', 'انتهى', 'تم', 'جاهز', 'تمام', 'اتقفل', 'حصل', 'ان', 'failed', 'skipped', 'attached', 'returned', 'stays', 'keeps', 'opens', 'لسه', 'مطلوب'];

// When the SECOND word is one of these, the line is status wording, not a step ("Open issues remain", "Review verdict: PASS",
// "راجع الوكيل التغيير"). A number as the second word ("Run 3 of 5 passed") and a first word ending in ":" ("Review: ...") are skipped too.
const STATUS_SECOND_WORDS = ['questions', 'issues', 'prs', 'source', 'items', 'findings', 'verdict', 'time', 'errors', 'check', 'handler', 'results', 'agent', 'log', 'step', 'count', 'run', 'by', 'going', 'for', 'الوكيل', 'المالك', 'المراجع'];

// A second word like these means the verb takes an object ("Run this: npm test", "Open the admin now"): never status wording.
const DETERMINERS = ['the', 'a', 'an', 'this', 'that', 'it', 'these', 'those', 'your', 'each', 'all', 'ده', 'دي', 'دا', 'هذا', 'هذه', 'كل'];

// A line before a shell block that only describes the command or its result ("The gate command is:", "the output:") makes the
// block narration, not a step. The first word being a past-tense / first-person form (OWN_ACTION_WORDS) does the same.
// Matched on the line with Arabic marks dropped and alef forms folded.
const NARRATION_CUES = /\b(?:command (?:is|was)|output|results?|used|does|log|executed|performs)\b|\u0627\u0644\u0627\u0645\u0631 \u0627\u0644\u0645\u0633\u062A\u062E\u062F\u0645|\u0627\u0644\u0646\u062A\u064A\u062C[\u0629\u0647]/;

// Fenced blocks with one of these tags hold a command the owner is asked to run.
// "The command:" (the colon is dropped by the word normalizing, so this one is tested on the raw line).
const RAW_NARRATION_CUE = /\bcommand:\s*$/i;

const SHELL_TAGS = ['bash', 'sh', 'shell', 'zsh', 'console', 'terminal', 'shellsession'];

// Write this (an HTML comment, invisible when rendered) in a message that has no owner step to silence the check for it.
const NO_STEP_MARKER = '<!-- no-owner-step -->';

module.exports = { STEP_VERBS, LEAD_IN_WORDS, LEAD_IN_PHRASES, CONDITION_WORDS, SUGGESTION_WORDS, OWN_ACTION_WORDS, SKIP_PHRASES, STATUS_WORDS, STATUS_SECOND_WORDS, NARRATION_CUES, RAW_NARRATION_CUE, DETERMINERS, SHELL_TAGS, NO_STEP_MARKER };
