// The words of the state-claim check (lib/state-claims.js): what the coordinator writes, never shown to the owner.
const WORDS = {
  merged: 'merged|اتدمجت|اتدمج|اتمرجت|اتمرج|دمجت|مدموجة|مدموج',
  done: 'done|finished|completed|خلصت|خلصانة|خلصان|خلص|اكتملت|منتهية',
  passed: 'passed|نجحت|نجح|ناجحة',
  running: 'running|شغالة|شغاله|شغال|جارية',
};
const WORD = Object.values(WORDS).join('|');
// A sentence with any of these says something other than "this is so now": no, not yet, if, when, after, will, was, should, waiting.
const UNSURE_EN = /\b(?:not|never|no|none|nothing|if|when|whether|once|after|until|unless|before|will|would|should|could|may|might|can|must|yesterday|earlier|previously|last|was|were|had|expect\w*|wait\w*|pending|assum\w*|think|thought|claim\w*|said|says|report\w*|almost|nearly|half|partly)\b|n['’]t\b/i;
const UNSURE_AR = /(?<![\p{L}])[وف]?(?:مش|مو|ما|مافيش|مفيش|لم|لن|لا|ليس|ليست|لو|إذا|اذا|إن|لما|عندما|بعد|بعدما|قبل|قبلها|حتى|لحد|أول|اول|امبارح|إمبارح|أمس|كان|كانت|كانوا|سابقا|سابقاً|مفروض|المفروض|لازم|ممكن|يمكن|قد|هل|مستني|مستنية|منتظر|منتظرة|غير|تقريبا|تقريباً|نص|قال|بيقول|تقرير|أظن|اظن|سوف|[هح][تين]\p{L}{2,})(?![\p{L}])/u;
// "done" and "passed" of a stage of the work (a review, a build, a test) are not about the task.
const STAGE = /\b(?:review\w*|build\w*|fix\w*|agent|research|plan\w*|tests?|step|part|stage|round|draft)\b|مراجع|المراجع|بناء|البناء|بنا|وكيل|الوكيل|بحث|البحث|اختبار|الاختبار|خطوة|جزء|مرحلة|جولة/iu;
// A header line (it ends in ":", or is a markdown heading) with one of these, or with a doubt above, says that the lines under it
// are a plan, a goal or a condition: none of them is read, up to a blank line or the next header.
const HEADER_DOUBT = /\b(?:plan\w*|goal\w*|then|next|target\w*|todo|to do|yet|left|remaining|criteria|steps?|order|to close|to finish)\b|الهدف|هدف|الخطة|خطة|الخطوات|لسه|الباقي|باقي|المطلوب|عايزين|الجاي|الجاية|بعدين|المتوقع|ترتيب|(?<![\p{L}])[وف]?ه(?![\p{L}])/iu;
// "شغالة" on its own says as often "it works" as "it is being worked on": only "لسه شغالة" is read as running.
const WORKS = /^شغال/;
const STILL = /(?<![\p{L}])لسه(?![\p{L}])/u;
// "passed" in a line that also speaks of a failure says which part passed, not that the gate did.
const FAILURE = /\bfail\w*|فشل|فاشل|وقع/iu;
const SENTENCES = /(?<=[.!])\s+|(?<=[؛])/u;
const MARK = String.raw`(?:(?:[-+•]|\p{Nd}+[.)])\s+)?[\s✅✔☑🟢❌️]*(?:(?:and|now|و|تم|دلوقتي)\s+)?`;
const GATE_OF = String.raw`(?:(?:the\s+)?gate\s+(?:of|for)\s+|(?:ال)?بوابة\s+)`;
const AFTER = new RegExp(`^(?:['’]s)?\\s*(?:(?:—|–|-|:|=|→)\\s*)?((?:gate|البوابة|بوابتها|بوابته)\\s+)?(?:(?:is|are|has been|now|still|just|got|دلوقتي|لسه|تم)\\s+)*(${WORD})(?![\\p{L}\\p{N}_])`, 'iu');
const TAIL = /^\s*(?:(?:(?:into|to|on)\s+main|(?:في|على|ف)\s+main|now|successfully|دلوقتي|بنجاح)(?![\p{L}\p{N}_]))?\s*[✅✔️]*\s*(?:$|[.!,،;؛—–]|\s-\s)/u;
const ENDS = /^\s*(?:(?:(?:into|to|on)\s+main|(?:في|على|ف)\s+main|now|successfully|دلوقتي|بنجاح)(?![\p{L}\p{N}_]))?\s*[✅✔️]*\s*[.!]?\s*$/u;
const CLAUSE_END = /[.!;؛،,]\s|[;؛،]|\s[—–-]\s/gu;

module.exports = { WORDS, WORD, UNSURE_EN, UNSURE_AR, STAGE, MARK, GATE_OF, AFTER, TAIL, ENDS, CLAUSE_END, SENTENCES, HEADER_DOUBT, WORKS, STILL, FAILURE };
