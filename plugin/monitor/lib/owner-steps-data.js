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

// A verb written with a hamza ("أفتح") is either "I open" or an order with a stray or a form IV hamza. These later words
// in the same sentence show that the writer speaks about themself ("by myself", "I").
const FIRST_PERSON_WORDS = ['بنفسي', 'انا'];

// Order words that are also nouns: "شغل" is "run" and "the work of", "فعل" is "enable" and "the act of". Written with a shadda they
// are orders. Without one, a past-tense verb about the same thing makes the line news ("the work of the next release was gathered"),
// and a word listed with objects is an order only when one of them follows it: a command, a tool, a page, "the monitor", "it".
const NOUN_VERBS = {
  'شغل': { objects: ['الامر', 'امر', 'الاوامر', 'السكربت', 'السكريبت', 'السيرفر', 'الخادم', 'الخدمه', 'السيرفس', 'الاختبارات', 'الاختبار', 'التيستات', 'الفحص', 'البوابه', 'الجيت', 'المونتر', 'المونيتور', 'المراقب', 'اللوحه', 'البرنامج', 'التطبيق', 'الاداه', 'البلاجن', 'الاضافه', 'الخاصيه', 'الوضع', 'الصفحه', 'الموقع', 'المتصفح', 'الترمينال', 'الجهاز', 'الماك', 'المحاكي', 'الملف', 'الترحيل', 'الديمو', 'ده', 'دي', 'دا', 'هذا', 'هذه', 'كل'] },
  'فعل': {},
};
// Past-tense verbs that make such a line news: these, and any "ات…" form that is not an order itself.
const NEWS_VERBS = ['خلص', 'خلصت', 'انتهي', 'انتهت', 'تم', 'تمت', 'اكتمل', 'اكتملت', 'نجح', 'نجحت', 'فشل', 'فشلت', 'وقف', 'وقفت', 'بقي', 'بقت', 'كان', 'كانت', 'وصل', 'وصلت', 'نزل', 'نزلت', 'اندمج', 'اندمجت'];
const REFLEXIVE_ORDERS = ['اتاكد', 'اتاكدي', 'اتفرج', 'اتصل', 'اتبع', 'اتكلم', 'اتصرف', 'اترك', 'اتجه', 'اتجاه', 'اتصال', 'اتفاق'];
// After one of these another thing is spoken of: "run the server that stopped".
const NEW_SUBJECT = ['اللي', 'الي', 'الذي', 'التي', 'ما', 'لو', 'اذا', 'لما', 'بعد', 'قبل', 'لان', 'عشان', 'ان', 'انه', 'انها', 'انهم'];
// "راجع ل…" and "راجع الى" say what something is due to, or that it goes back: "راجع للكاش".
const DUE_TO = /^راجع (?:الي|لان|لل\p{L}+)(?!\p{L})/u;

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

// A message that has this is not checked. No longer suggested anywhere (some apps show it as text); kept for projects that use it.
const NO_STEP_MARKER = '<!-- no-owner-step -->';

// ---- asks that are neither a question nor an instruction (lib/owner-asks.js) ----
// Matched on one sentence, lowercased, with Arabic marks dropped, alef forms, final ya and ta marbuta folded, apostrophes dropped.
const START = '(?<!\\p{L})';
const END = '(?!\\p{L})';
const anyOf = (...patterns) => new RegExp(patterns.join('|'), 'u');

const OWED = '(?:ok|go-ahead|approval|decision|answer|reply|choice|confirmation)';
// What may follow it; another noun makes it a name ("your reply header").
const OWED_END = '(?=\\s*(?:$|[^\\p{L}\\p{N}\\s]|(?:on|for|to|in|at|by|before|after|about|and|or|so|if|as|with|via|first|now|here|there|today|again|until|since|because|whether|when|once|then|too|is|from)\\b))';
// The words after this are what a program or a page says: "the script prints: …".
const NARRATED = /\b(?:prints?|printed|shows?|says?|displays?|outputs?|reads?|logs?)\b[^.:]{0,20}: .*$/;
// A text or a page explains that something may need the owner: "the guide now says it may need your approval". Only with that "may".
const EXPLAINED = new RegExp(`${START}(?:ال)?(?:شرح|دليل|رساله|نص|تعليمات|وثائق|صفحه|تلميح)${END}(?: (?:بقي|بقت))? (?:ب?[يت](?:قول|وضح|ذكر|شرح))${END}[^.,:;\\u060C\\u061B]{0,40}${START}(?:ممكن|قد|ربما) [يت]حتاج (?:الي )?(?:رايك|قرارك|موافقتك|اختيارك|مراجعتك|تاكيدك)${END}`, 'gu');
// The owner is waited on: "waiting for your approval", "TASK-7 needs your decision", "type «ship 1.4»".
const WAITS = anyOf(
  `${START}[وف]?(?:مستني|مستنيه|مستنيين|منتظر|منتظره|بانتظار|في انتظار|بستني|محتاج|محتاجه|محتاجين|يحتاج|تحتاج|فاضل|فاضله|باقي|يلزم|لسه)${END}[^.]{0,40}${START}(?:منك|ردك|رايك|قرارك|موافقتك|اختيارك|مراجعتك|تاكيدك|كلمتك)${END}`,
  `${START}(?:و?مستني|و?بانتظار|و?منتظر)${END}[^.]{0,6}«`,
  `${START}(?:اكتب|اكتبلي|رد ب|قول(?! (?:كان|ال(?!جمله|عباره|كلمه)))|قولي|قوللي)${END}[^.«]{0,30}«`,
  `\\b(?:waiting (?:for|on)|awaiting|pending) (?:you[.,]|your ${OWED}${OWED_END})`,
  `\\bneeds? (?:a |an )?(?:your ${OWED}${OWED_END}|(?:decision|approval|answer|reply|ok) from you\\b)`,
  '(?:^[-•\\d.) ]*|[,;:] |\\bplease |\\bjust )(?:reply|answer|respond|type|say) (?:with )?["\\u201c«]');
// A line that opens with what the owner owes: "- Your decision on the library".
// "- Your choice is written in the file" tells what happens to it.
const OWED_HEAD = /^\s*(?:[-*•]|\d+[.)])\s*(?:(?:قرارك|موافقتك|مراجعتك|اختيارك|تاكيدك)(?! ب?[يت]ت?(?:كتب|حفظ|سجل|خزن)(?!\p{L}))|your (?:decision|approval|review|answer|choice)(?! [^.]*\b(?:is|are|was|were|has|now)\b(?! (?:still )?(?:needed|required|pending))))(?!\p{L})/u;
// An offer that hangs on the owner's wish: "if you'd like …, …", "I can … if you want", "let me know if you want …".
const WISH = '(?:you(?:d| would)? (?:like|want|prefer|wish|agree|approve)|youre (?:ok|happy))\\b';
const OFFERS = anyOf(
  `${START}و?(?:لو|اذا|ان)${END} (?:انت )?${START}(?:عايز|عايزه|عايزني|عاوز|حابب|حبيت|تحب|موافق|وافقت|اردت|رغبت|احببت|شئت|عجبتك)${END}`,
  `(?:^[-•\\d.) ]*|[,;:] )(?:and |or |but |also )?if ${WISH}(?! (?:more|to (?:revert|undo|see|read))\\b)`,
  `\\bif ${WISH}.*\\b(?:i can|i could|ill|i will)\\b`, `\\b(?:i can|i could|ill|i will)\\b.*\\bif ${WISH}`,
  `\\blet me know (?:(?:if|whether) (?:${WISH}(?! (?:more|anything)\\b)|(?:i|we) should\\b)|which\\b|your (?:decision|choice|answer|preference)\\b)`);
// "Nothing else is needed from you" denies the rest, not the ask it stands beside.
const NOT_THE_REST = `(?! (?:else|other|more|further)\\b)(?![^.]{0,25}${START}(?:تاني|تانيه|اخر|اخري)${END})`;
// Later: "once the tests pass I will ask". Read in the ask's whole sentence, up to a semicolon: "once …, …" rules both halves.
const LATER = anyOf(
  `${START}(?:غير لما|لما|اول ما|بعد ما|بعدها|بعدين|ساعتها|بعد|هيستني|هستني|واستناك|هيبقي|ه?طلب)`,
  `\\b(?:once|after|when|until)\\b${NOT_THE_REST}[^.]{0,60}\\b(?:need|wait|ask|you)`);
// Nothing: "nothing is needed from you". It cancels only the ask in its own clause: "I will not push, TASK-7 needs your decision"
// still asks. "and" opens a new clause after "not", but not after "nothing" ("nothing in the page and the server needs …").
const NO_AND = '(?:(?! and |\\sو)[^.])';
const DENIED = anyOf(
  `${START}مش ه(?!${NO_AND}*\\sو)`,
  `${START}[وف]?(?:مفيش|ليس|لا يوجد|بدون)${END}${NOT_THE_REST}[^.]{0,25}(?:مطلوب|منك|محتاج)`,
  `${START}[وف]?مش${END}${NOT_THE_REST}${NO_AND}{0,25}(?:مطلوب|منك|محتاج)`,
  `${START}[وف]?(?:مفيش|مافيش|ليس|لا يوجد|لا شيء|غير)${END}${NOT_THE_REST}[^.]{0,40}${START}منك${END}`,
  `${START}[وف]?(?:مش|لا)${END}${NOT_THE_REST}${NO_AND}{0,40}${START}منك${END}`,
  `\\b(?:no|none)\\b${NOT_THE_REST}[^.,;:]{0,40}\\b(?:needed|required|expected|wanted) (?:from|of|by) you\\b`,
  `\\b(?:nothing|no longer)\\b${NOT_THE_REST}[^.]{0,60}\\b(?:need|wait|ask|you)`,
  `\\bnot\\b${NOT_THE_REST}${NO_AND}{0,60}\\b(?:need|wait|ask|you)`);
// Where one clause ends and the next begins.
const CLAUSE_MARK = /[,:()\u060C]|\s[-\u2013\u2014]\s|\s(?:but|because|so|بس|لكن|لان|عشان)(?=\s)/gu;
const PART_MARK = /(?<=[;\u061B])/u;
// Work that waits for the coordinator does not wait for the owner: these words are taken out before the sentence is read.
const COORDINATOR_WAITS = new RegExp(`${START}و?(?:بانتظار|في انتظار|منتظر|منتظره|مستني|مستنيه) المنسق${END}|\\b(?:waiting (?:for|on)|awaiting|pending) the coordinator\\b`, 'gu');
// After the comma of an offer, these say how to do it, not that it waits: "if you want the old behaviour, set FLAG=1".
const HOW_TO_VERBS = ['set', 'run', 'see', 'read', 'use', 'add', 'pass', 'remove', 'change', 'try', 'استخدم', 'اضف', 'غير', 'شوف'];
// Work left for later: "the next step is …", "what is left before the release is …". It must be a task, or it is forgotten.
// A sentence that says nothing is left: "the next step is nothing", "what is left before the release: none", "we postponed
// nothing". NONE is read right after the match or after a later "is" or ":" of the same clause; NOTHING_BEFORE before it.
const NONE = `(?:none|nothing|no|running|done|automatic|complete|optional|ولا حاجه|لا شيء|مفيش|مافيش|لا يوجد|اختياري|اختياريه|تلقائي)${END}`;
const NOT_LEFT = `(?![\\s:]*(?:(?:is|are|هو|هي)[\\s:]+)?${NONE})(?![^.;,:]{0,40}(?::|\\s(?:is|are|هو|هي)\\s)\\s*${NONE})`;
const NOTHING_BEFORE = `(?<!${START}(?:nothing|مفيش|مافيش|لا يوجد|ليس هناك|لا شيء|ولا حاجه)${END}[^.;,:]{0,30})`;
const LEFT_PATTERNS = [
  `${START}الخطوه (?:الجايه|القادمه|التاليه) (?:هي|:)`, `${START}(?:و?(?:اللي|الي) (?:فاضل|باقي)|و?الباقي|و?المتبقي) (?:قبل|هو|هي|علي|:)`, `${START}(?:مؤجل|مؤجله|اجلنا)${END}`,
  '\\bnext steps? (?:is|are|will be)\\b', '^[-• ]*(?:next steps?|remaining(?: work| steps?)?|still to do):',
  '\\bwhat(?: i)?s (?:still )?left (?:to do|before)\\b', '\\b(?:is|are) still (?:left )?to do\\b(?!:)',
  // "for later" ends the clause or names a time; "left in the queue for later processing" is how the code behaves
  '\\bleft (?![^.]{0,60}\\bnothing\\b)[^.]{0,60}\\bfor later\\b(?= *(?:$|[^\\p{L}\\p{N} ]|(?:release|version|session|round|pass|pr|task|change|commit|if|and|but|so|because|as)\\b))',
  '\\b(?:i|we|ive|weve|is|are) postponed\\b'];
const LEFT_FOR_LATER = new RegExp(`${NOTHING_BEFORE}(?:${LEFT_PATTERNS.join('|')})${NOT_LEFT}`, 'u');
// A bold line or a heading that ends in a question mark and has text under it is a section title, unless it asks the owner for
// permission or a choice (hooks/session-guard.js). Matched like the asks above.
const ASKS_THE_OWNER = anyOf(
  '\\b(?:shall (?:i|we)|should (?:i|we)|may i|do you (?:want|prefer|agree|approve|need me)|would you (?:like|prefer|rather)|want me to|you want me|which (?:one )?(?:do|would|should) (?:you|i|we)|^(?:ok|okay|ready) to)\\b',
  `${START}(?:و)?(?:تحب|تحبي|عايز|عايزه|عايزني|عاوز|تفضل|تختار|موافق|توافق|ينفع)${END}`,
  `${START}(?:و)?(?:هل )?(?:ن|ا)(?:رفع|دفع|دمج|نشر|كمل|بدا|عمل|مسح|شيل|غير|ضيف)${END}`);
// What follows such a title can also show it: the text only waits for the answer, or only lists the options of a choice.
const WAITS_FOR_ANSWER = /^(?:i(?:ll| will) wait|waiting\b|let me know|tell me|your call|مستني|هستني|قولي|قوللي)/u;
const CHOICE_TITLE = /^\W*which\b|\s(?:or)\s|(?<!\p{L})(?:انهي|ولا)(?!\p{L})/u;
const TELLS_OF_THE_PAST = /\b(?:changed|was|were|did|got|failed|broke)\b|(?<!\p{L})(?:اتغير|كان|كانت|حصل)(?!\p{L})/u;

// A question with more text after it is taken as asked of the owner only when it matches ASKS_THE_OWNER and is not answered
// at once: "Should I restart it? No: it reloads by itself."
const ANSWERED_AT_ONCE = /^(?:yes|no|نعم|لا|ايوه)\s*(?:[.,:\u060C]|\s[-\u2013\u2014]\s)/u;

// The phrase the owner is told to type.
const TYPE_PHRASE = /(?:اكتب|اكتبلي|رد ب|قولي|مستني|type|reply|answer|respond|say)[^«"\u201c]{0,30}[«"\u201c]([^»"\u201d]+)[»"\u201d]/u;

module.exports = { NOUN_VERBS, NEWS_VERBS, REFLEXIVE_ORDERS, NEW_SUBJECT, DUE_TO, LATER, DENIED, CLAUSE_MARK, PART_MARK, LEFT_FOR_LATER, ASKS_THE_OWNER, WAITS_FOR_ANSWER, ANSWERED_AT_ONCE, CHOICE_TITLE, TELLS_OF_THE_PAST, NARRATED, EXPLAINED, WAITS, OWED_HEAD, OFFERS, COORDINATOR_WAITS, HOW_TO_VERBS, TYPE_PHRASE, STEP_VERBS, LEAD_IN_WORDS, LEAD_IN_PHRASES, CONDITION_WORDS, SUGGESTION_WORDS, OWN_ACTION_WORDS, FIRST_PERSON_WORDS, SKIP_PHRASES, STATUS_WORDS, STATUS_SECOND_WORDS, NARRATION_CUES, RAW_NARRATION_CUE, DETERMINERS, SHELL_TAGS, NO_STEP_MARKER };
