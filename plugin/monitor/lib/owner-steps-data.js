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

// ---- the way back to AgentDesk's own commands ----
// "If you want it back, run /agentdesk:start" tells how to undo something and asks for nothing, so lib/owner-steps.js takes it
// out before the step and offer checks read the message. Only that shape: a wish of the owner's ("if you want …") with no "me",
// "I", "we", "and" or "or" in it, one run word and one AgentDesk command, in either order, ending the sentence. A question mark
// or more words after it leave the sentence as it is.
const MARKS = '[\\u064B-\\u0652\\u0640]*';
const marked = (...words) => `(?:${words.map((word) => [...word].join(MARKS) + MARKS).join('|')})(?![\\p{L}\\p{M}])`;
const WAY_BACK_IF = `(?:if you(?:['\u2019]d| would)? (?:want|like|wish|need)(?![\\p{L}])|${marked('لو', 'إذا', 'اذا')} (?:${marked('انت', 'إنت')} )?${marked('عايز', 'عايزه', 'عايزة', 'عاوز', 'عاوزه', 'عاوزة', 'حابب', 'حابة', 'حبيت', 'تحب', 'أردت', 'اردت', 'رغبت', 'احتجت')})`;
// The rest of the wish: a few words of one clause.
const WISH_REST = `(?:(?!(?<![\\p{L}\\p{M}])(?:me|i|we|us|and|or|أنا|انا|إني|اني)(?![\\p{L}\\p{M}]))[^.,;:!?\\u061F\\u060C\\u061B\\n/()]){0,60}?`;
const RUN_WORD = `(?:(?:run|type|use)(?![\\p{L}])|${marked('شغل', 'شغلي', 'اكتب', 'اكتبي', 'استخدم', 'استخدمي')})`;
const RUN_COMMAND = `(?:(?:just|simply) )?${RUN_WORD} {1,3}[\`*_]{0,3}/agentdesk:(?:start|stop|status|init)(?![\\p{L}\\p{N}_-])[\`*_]{0,3}(?: (?:again|any ?time|${marked('من تاني', 'تاني')}))?`;
const WAY_BACK = new RegExp(
  `(?<=^[ \\t]{0,8}(?:(?:[-*+•]|\\p{Nd}{1,3}[.)])[ \\t]{1,3})?|[.!;:,(\\u060C\\u061B\\u2014\\u2013][ \\t]{0,3}|[ \\t]-[ \\t])[*_]{0,3}(?:(?:and|but|or) )?(?:و|بس )?`
  + `(?:${WAY_BACK_IF}${WISH_REST}(?:[ \\t]?[,:\\u060C\\u2014\\u2013-])?[ \\t]{1,3}(?:(?:then|just) )?${RUN_COMMAND}|${RUN_COMMAND},? {1,3}${WAY_BACK_IF}${WISH_REST})`
  + `(?=[*_]{0,3}[ \\t]{0,3}(?:[.!;)\\u061B\\u2026]|\\r?$))`, 'gimu');

// ---- asks that are neither a question nor an instruction (lib/owner-asks.js) ----
// Matched on one sentence, lowercased, with Arabic marks dropped, alef forms, final ya and ta marbuta folded, apostrophes dropped.
const START = '(?<!\\p{L})';
const END = '(?!\\p{L})';
const anyOf = (...patterns) => new RegExp(patterns.join('|'), 'u');

const OWED = '(?:ok|go-ahead|approval|decision|answer|reply|choice|confirmation|review)';
// What may follow it; another noun makes it a name ("your reply header").
const OWED_END = '(?=\\s*(?:$|[^\\p{L}\\p{N}\\s]|(?:on|for|to|in|at|by|before|after|about|and|or|so|if|as|with|via|first|now|here|there|today|again|until|since|because|whether|when|once|then|too|is|from)\\b))';
const OWED_HERE = `your (?:${OWED}${OWED_END}|review of\\b)`;
// The words after this are what a program or a page says: "the script prints: …".
const NARRATED = /\b(?:prints?|printed|shows?|says?|displays?|outputs?|reads?|logs?)\b[^.:]{0,20}: .*$/;
// A text or a page explains that something may need the owner: "the guide now says it may need your approval". Only with that "may".
const EXPLAINED = new RegExp(`${START}(?:ال)?(?:شرح|دليل|رساله|نص|تعليمات|وثائق|صفحه|تلميح)${END}(?: (?:بقي|بقت))? (?:ب?[يت](?:قول|وضح|ذكر|شرح))${END}[^.,:;\\u060C\\u061B]{0,40}${START}(?:ممكن|قد|ربما) [يت]حتاج (?:الي )?(?:رايك|قرارك|موافقتك|اختيارك|مراجعتك|تاكيدك)${END}`, 'gu');
// "None of them is waiting for you", "ولا واحدة فيهم مستنية …": the negation, what it is about and the waiting verb are taken
// out before the sentence is read, so an ask beside them is still read. Only these subjects, with nothing else before the verb:
// in "ولا واحدة خلصت ومستني قرارك" another verb comes first, and the ask stays.
const NONE_SUBJECT = '(?:واحد|واحده|مهمه|تاسك|كارت|بطاقه|حاجه)';
const NONE_OF = '(?:فيهم|فيهن|فيها|منهم|منهن|منها|من (?:دول|ال\\p{L}+|\\p{Nd}+))';
const NONE_WAITS = new RegExp([
  `${START}[وف]?(?:(?:مفيش|مافيش|ما فيش) (?:ولا )?|ولا )(?:اي )?${NONE_SUBJECT}(?: ${NONE_OF})?(?: (?:دلوقتي|لسه|حاليا))? (?:مستني|مستنيه|مستنيين|منتظر|منتظره|بانتظار|محتاج|محتاجه|يحتاج|تحتاج|فاضل|فاضله|باقي)(?:ك|اك)?${END}`,
  '\\b(?:none of (?:them|these|those|the (?:[\\p{L}\\p{Nd}-]+ ){0,2}?(?:tasks?|cards?|items?))|neither of (?:them|these|those)|not (?:one|a single one) of (?:them|these|those)|no (?:other )?(?:task|card|item|one)) (?:(?:is|are) )?(?:(?:currently|now|still) )?(?:waiting (?:for|on)|waits (?:for|on)|awaiting|pending|needs?)\\b',
].join('|'), 'gu');
// "TASK-7 is done, your approval is pending", "your approval is required for the deploy": the answer comes first, at the start of a clause, so
// "if your approval is required" is not one, nor is a sentence that tells how things work ("… is required for every deploy").
// Nor what a page or a program says (SAYS_AR; NARRATED does this for English): "الكارت بيقول: موافقتك مطلوبة".
const SAYS_AR = `${START}(?:ال)?(?:كارت|بطاقه|صفحه|لوحه|رساله|نص|دليل|سكربت|سكريبت|امر) ب?[يت](?:قول|عرض|كتب|طبع)${END}[^.:]{0,20}: `;
const STILL_OWED = [
  `(?:^[-•\\d.) ]*|[,;:(] ?|[\u2013\u2014-] |\\b(?:and|but|so) )your ${OWED} is (?:still )?(?:pending|required|needed)\\b(?! no (?:longer|more)\\b)(?![^.]*\\b(?:every|each|any|always|only|never|if|when|whenever|unless|default)\\b)`,
  `(?:^[-•\\d.) ]*|[,;:(\u060C\u061B] ?|[\u2013\u2014-] | و)(?<!${SAYS_AR}[^.]*)و?(?:قرارك|موافقتك|اختيارك|ردك|رايك|تاكيدك|مراجعتك)(?: (?:علي|في|عن|بخصوص)(?: (?!(?:مش|غير|لم|لا|ما|مبقتش|مابقتش|ليست?|كانت?|كل|اي)${END})[^ .,;:\u060C\u061B]+){1,4}?)? (?:لسه )?(?:مطلوب|مطلوبه|معلق|معلقه)${END}(?![^.]*${START}(?:ل?كل|لاي|اي|دايما|دائما|لو|اذا|لما)${END})`,
];
// The owner is waited on: "waiting for your approval", "TASK-7 needs your decision", "type «ship 1.4»".
const WAITS = anyOf(
  `${START}[وف]?(?:مستني|مستنيه|مستنيين|منتظر|منتظره|بانتظار|في انتظار|بستني|محتاج|محتاجه|محتاجين|يحتاج|تحتاج|فاضل|فاضله|باقي|يلزم|لسه)${END}[^.]{0,40}${START}(?:منك|ردك|رايك|قرارك|موافقتك|اختيارك|مراجعتك|تاكيدك|كلمتك)${END}`,
  `${START}(?:و?مستني|و?بانتظار|و?منتظر)${END}[^.]{0,6}«`,
  `${START}(?:اكتب|اكتبلي|رد ب|قول(?! (?:كان|ال(?!جمله|عباره|كلمه)))|قولي|قوللي)${END}[^.«]{0,30}«`,
  `\\b(?:waiting (?:for|on)|awaiting|pending) (?:you[.,]|${OWED_HERE})`,
  ...STILL_OWED,
  `\\bneeds? (?:a |an )?(?:${OWED_HERE}|(?:decision|approval|answer|reply|ok) from you\\b)`,
  '(?:^[-•\\d.) ]*|[,;:] |\\bplease |\\bjust )(?:reply|answer|respond|type|say) (?:with )?["\\u201c«]');
// A line that opens with what the owner owes: "- Your decision on the library".
// "- Your choice is written in the file" tells what happens to it.
const OWED_HEAD = /^\s*(?:[-*•]|\d+[.)])\s*(?:(?:قرارك|موافقتك|مراجعتك|اختيارك|تاكيدك)(?! ب?[يت]ت?(?:كتب|حفظ|سجل|خزن)(?!\p{L}))|your (?:decision|approval|review|answer|choice)(?! [^.]*\b(?:is|are|was|were|has|now)\b(?! (?:still )?(?:needed|required|pending))))(?!\p{L})/u;
// The owner's answer has arrived: "the agent received your decision and goes on", "your decision reached the agent", "TASK-7 was
// waiting for your decision and the agent received it". These words are taken out and the rest of the sentence is read. Only these
// plain shapes, up to the end of their clause, and only in a sentence with no word of IN_DOUBT: a missed ask is worse than a false alarm.
const ANSWER = '(?:قرارك|موافقتك|اختيارك|ردك|رايك|تاكيدك)';
const ARRIVED = '(?:وصل|وصلت|وصله|وصلها|وصلهم|وصلني|وصلنا)';
const WAITING = '(?:مستني|مستنيه|مستنيين|منتظر|منتظره|بانتظار|في انتظار|محتاج|محتاجه|محتاجين)';
const CLAUSE_START = '(?<=^[-•\\d.) ]{0,8}|[,;:(\\u060C\\u061B] ?)';
const CLAUSE_END = '(?= ?(?:$|[.,;\\u060C\\u061B]| و| and\\b))';
const RECEIVED = new RegExp([
  `${CLAUSE_START}و?(?:ال\\p{L}+ )?(?:استلم|استلمت|استلمنا|استلموا|${ARRIVED}) ${ANSWER}${CLAUSE_END}`,
  `${CLAUSE_START}و?${ANSWER} ${ARRIVED}(?: لل\\p{L}+)?${CLAUSE_END}`,
  `${START}كان(?:ت|وا)? ${WAITING} ${ANSWER}(?=[,;\\u060C\\u061B]? و(?:ال\\p{L}+ )?(?:استلمه|استلمها|استلمته|استلمتها|وصله|وصلها|وصلني|وصلنا)${CLAUSE_END})`,
  `\\b(?:was|were|had been) (?:waiting (?:for|on)|awaiting) your ${OWED}(?=[,;]? (?:and )?(?:(?:the|its) agent|it|i|we) (?:(?:has|have) )?(?:received|got) it${CLAUSE_END})`,
  `${CLAUSE_START}your (?:decision|approval|answer|choice) (?:has )?(?:reached (?:the|its) agent|arrived)${CLAUSE_END}`,
].join('|'), 'gu');
// Something else is said of that answer, or another one is needed.
const IN_DOUBT = anyOf('[?\\u061F]',
  '\\b(?:not|never|no|nobody|none|nothing|without|unless|still|yet|wrong|late|confirm|please|again|new|another|needs?|wants?|if|whether|once|when|until|till|before|after|but|\\p{L}+(?:sn|dn|ven|on|ren)t)\\b',
  `${START}[وف]?(?:محدش|حد|مش|ولا|لا|مفيش|مافيش|ما|لم|غير|الا|غلط|متاخر|متاخره|ناقص|ناقصه|تاني|تانيه|جديد|جديده|عايز|عايزه|لو|اذا|لما|هل|قبل|بعد|ياريت|لكن|بس|${WAITING})${END}(?<!${START}كان(?:ت|وا)? ${WAITING})`);
// What stands right before the title of a card when the ask is about that card: "your decision on "…"", "your answer on the card "…"",
// or the card opens the sentence. An answer word elsewhere is about something else ("your approval to delete it, see "…"").
const ASKED_ON = new RegExp(`(?:^[-•\\d.) ]*(?:the )?card|\\byour ${OWED} (?:on|for|about|in|of)(?: the)?(?: card)?|^[-•\\d.) ]*(?:ال)?(?:كارت|بطاقه)|${START}${ANSWER} (?:في|علي|عن)(?: (?:ال)?(?:كارت|بطاقه))?) ?$`, 'u');
const ANSWER_WORDS = new RegExp(`\\b(?!review\\b)${OWED}\\b|\\byour review\\b|${START}[وفب]?${ANSWER}${END}`, 'gu');
// Something waits for the owner without an answer word: "TASK-8 is waiting for you".
const WAITS_ON_YOU = anyOf('\\b(?:waiting (?:for|on)|awaiting) you\\b', `${START}[وف]?${WAITING}${END}[^.]{0,40}${START}منك${END}`, `${START}[وف]?(?:(?:مستني|منتظر)ا?ك|بانتظارك|في انتظارك)${END}`);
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
// "and" does not end a clause in general ("nothing in the page and the server needs …"). It does after a finished denial
// ("nothing is needed from you and …") when what follows asks in its own words and denies nothing; anything less clear stays
// one clause, so it stays quiet.
const NEGATION = '(?:no|none|nothing|neither|nobody|never|not|without|isnt|arent|doesnt|dont|didnt|wont|cant|neednt)';
const AND_ASKS = `(?<=\\b(?:from|of|by|for|on) you(?: (?:right now|now|today|yet|here|for now|at the moment))?) and(?= (?:(?!${NEGATION}\\b)[^ .,;:]+ ){0,6}?(?:waiting (?:for|on)|awaiting|pending|needs?) (?:your\\b|(?:a |an )?(?:decision|approval|answer|reply|ok) from you\\b))`;
// The same in Arabic: "و" or "ولكن", at most one subject ("والنشر"), then the word that waits.
const WA_ASKS = `(?<=(?:منك|عليك)(?: (?:دلوقتي|حاليا|خالص|تاني|حالا|حاجه|هنا|في الباقي))?) (?=و(?:لكن|بس)? ?(?:(?:ال[^ .,]+|انا) )?(?:لسه )?(?:محتاج|محتاجه|محتاجين|مستني|مستنيه|مستنيين|منتظر|منتظره|بانتظار|في انتظار|بستني|فاضل|فاضله|باقي|يحتاج|تحتاج)(?!\\p{L}))`;
// Where one clause ends and the next begins.
const CLAUSE_MARK = new RegExp([/[,:()\u060C]|\s[-\u2013\u2014]\s|\s(?:but|because|so|بس|لكن|لان|عشان)(?=\s)/.source, AND_ASKS, WA_ASKS].join('|'), 'gu');
// An offer that explains how to do something still asks when it goes on to the owner's own say: "…, run X and approve the
// release". Only approving one of these things; "approve the sandbox prompt" is part of the how-to.
const SIGN_OFF = new RegExp([
  '\\b(?:and|then|but)(?: then)?(?: please)? (?:approve|sign off on) (?:the|this|that|my) (?:release|publish(?:ing)?|deploy(?:ment)?|merge|push|plan|rollout|upload|pr|pull request)\\b(?! (?:prompt|dialog|request|permission|command|script|step|button))',
  `${START}(?:و|و?(?:ثم|بس|لكن) )(?:وافق|وافقي) علي (?:ال)?(?:نشر|اصدار|رفع|دمج|خطه)${END}`,
].join('|'), 'u');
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

// For telling whether two texts are about one matter (lib/question-cards.js): words that name no subject, and the words of asking.
const STOP_WORDS = 'a an the to of on in for and or but is am are was be been do does did shall should will would can could may might '
  + 'i we you he she they me my your our it its this that these those there here now then so with at by from as if yes no ok okay please '
  + 'want wants like which what who when where why how not all any also new one some up out go '
  + 'هل ما ماذا ايه اي مين من في على عن الى مع أو أم ولا يا أن إن انا انت هو هي احنا ده دي دا كده هذا هذه ذلك التي الذي اللي لا نعم دلوقتي الآن '
  + 'جديد جديدة بنعم تحب تحبي عايز عاوز تريد ممكن لو لما بعد قبل كل كمان ايضا برضه بس ثم هنا';
const ASKING_WORDS = 'wait waiting awaiting need needs needed approval approve decision decide confirm confirmation answer reply input '
  + 'call choice word say ahead let know ready pending still before proceed continue '
  + 'مستني منتظر بانتظار انتظار محتاج موافقتك موافقة قرارك قرار ردك رد رأيك تأكيدك تأكيد أمرك كلامك قبلها عشان أكمل';

// Where an ask goes on to say what it waits for.
const PURPOSE_CLAUSE = /(?:^|\s)(?:so|before|after|until|once|when|عشان|علشان|قبل|بعد|لما|حتى|حتي)(?=\s|$)/i;

// Two asks in one message (lib/turn-analysis.js), matched on folded text.
// "The design is done and waits for your approval. Shall I start?": a bare go-ahead names no matter of its own, so an approval with
// no subject after it ("your approval", not "your approval on X") is the same thing.
const BARE_APPROVAL = /(?:موافقتك|your (?:approval|ok))[\s.!]*$/u;
const BARE_GO_AHEAD = /^\s*(?:(?:تحب )?(?:ا|ن)(?:بدا|كمل|نفذ|مشي)(?: في)?(?: (?:ال)?(?:تنفيذ|شغل)| فيه| فيها)?|(?:shall|should) (?:i|we) (?:start|begin|proceed|continue|go ahead)(?: implementing| the implementation| with (?:it|the implementation))?)\s*[?\u061F]\s*$/u;

// A matter an ask adds to what was asked before it (lib/turn-analysis.js, addedMatterOf), matched on folded text.
const ADDED = /(?:^|\s)و?(?:كمان|برضه|برضو|ايضا|كذلك)(?=$|[\s,\u060C])|\b(?:also|separately|as well|one (?:more|other) thing)\b/;
const ADDED_MATTER = /(?:(?:قرارك|رايك|موافقتك|ردك|اختيارك)(?: (?:كمان|برضه|ايضا))? (?:في|علي|بخصوص|عن)|\byour (?:decision|opinion|view|thoughts|approval|call|input|say) (?:also )?(?:on|about|for))\s+([^.,;:!?()\u060C\u061B\u061F]+)/;
const MATTER_END = /\s(?:كمان|برضه|برضو|ايضا|قبل|بعد|عشان|علشان|لما|وده|ودي|before|after|so|as|too|also)(?=\s|$)/;
const POINTS_BACK = /(?:^|\s)(?:ده|دي|دا|دول|هذا|هذه|ذلك|تلك|this|that|these|those|it|them)(?=\s|$)/;
const NO_THING = /^(?:(?:ال)?(?:توقيت|وقت|ميعاد|موعد|باقي|موضوع|امر|نقطه|نقطتين|حاله|حالتين|خطوه|تفاصيل|مطلوب|اتنين|كل|كلام|سؤال)|(?:اقرب|اسرع|اي|انسب)|(?:the )?(?:timing|time|schedule|rest|matter|point|details|step|options|question|both|one))(?=\s|$)/;
// An Arabic thing carries the article, on its first word or on the next one ("المكتبة", "لون الزرار"): "نشره" names nothing new.
const NAMED_AR = /^(?:[\u0621-\u064A]+ )?ال[\u0621-\u064A]{2}/;
module.exports = { ADDED, ADDED_MATTER, MATTER_END, POINTS_BACK, NO_THING, NAMED_AR, BARE_APPROVAL, BARE_GO_AHEAD, PURPOSE_CLAUSE, STOP_WORDS, ASKING_WORDS, NOUN_VERBS, NEWS_VERBS, REFLEXIVE_ORDERS, NEW_SUBJECT, DUE_TO, LATER, DENIED, CLAUSE_MARK, PART_MARK, LEFT_FOR_LATER, ASKS_THE_OWNER, WAITS_FOR_ANSWER, ANSWERED_AT_ONCE, CHOICE_TITLE, TELLS_OF_THE_PAST, NARRATED, EXPLAINED, WAITS, OWED_HEAD, OFFERS, COORDINATOR_WAITS, RECEIVED, IN_DOUBT, ASKED_ON, ANSWER_WORDS, WAITS_ON_YOU, HOW_TO_VERBS, TYPE_PHRASE, STEP_VERBS, LEAD_IN_WORDS, LEAD_IN_PHRASES, CONDITION_WORDS, SUGGESTION_WORDS, OWN_ACTION_WORDS, FIRST_PERSON_WORDS, SKIP_PHRASES, STATUS_WORDS, STATUS_SECOND_WORDS, NARRATION_CUES, RAW_NARRATION_CUE, DETERMINERS, SHELL_TAGS, NO_STEP_MARKER, WAY_BACK, NONE_WAITS, SIGN_OFF };
