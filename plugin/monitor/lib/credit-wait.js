// When a run on Console credit ended because of the service or the way to it, and not because of its work: what it was, and how long the
// work waits before it tries again (lib/credit-service.js). Pure, no I/O.
//
// INTERFACE
//   WAITS                   the ends that are no failure of a task: 'network' (no connection, or it was lost, or no answer came) and 'overloaded'
//                           (the service answered that it cannot now: 408, 429, 5xx)
//   serviceEnd(facts)       '' | one of WAITS | 'declined' (a safety check refused the request). facts: { status, code, stop, text } of claude's result
//   MAX_LOOKS               after so many looks in a row that found no connection (lib/credit-reach.js) one start goes all the same: about a day
//   mayHideAnswer(facts)    may a request of this run have been answered, and billed, without claude counting it? facts: { ended, text, retries, usage,
//                           answers, isAborted }. false only with proof for the whole run, see below
//   reasonOf(text)          what claude said of an error, to be shown: one short line without marks that nobody sees. For what is written and what is read back
//   pauseMs(tries)          before the next try, after so many that failed: it grows, up to an hour
//   MAX_WAITS               how often one task may wait, all its runs together. Then it ends as failed
//
// WHERE THE FACTS COME FROM
//   claude -p says in its result api_error_status, api_error ('connection_failed', 'request_timeout', 'unexpected_response') and stop_reason
//   ('refusal'); seen with 2.1.355 against a stand-in for the API. Older ones have only the words, so those are read too, but only where
//   no status came: they are claude's own words about its request. None of it leaves here but one of the fixed names above.
//
// WHAT PROVES THAT NOTHING WAS ANSWERED
//   claude tries again inside one run, and its last words are about its last request only: one before that may have been cut off in the middle of an answer. Its
//   'api_retry' events should tell, but 2.1.355 gives the same for all of them, error_status null and error 'unknown': for a refused connection,
//   an unknown host, a connection that was reset and an answer that was cut off. So a lost connection is free only when no token was counted, the last
//   request never got there, and each event names such a kind too, or there is none. An overloaded service is free when each event has such a
//   status and no answer had begun: then claude counted more input than the finished answers have, or gave a part of one ('aborted').
//   Whatever is missing or unclear counts as an answer.
const { redact } = require('./redact');

const WAITS = Object.freeze(['network', 'overloaded']);
const CONNECTION_CODES = ['connection_failed', 'request_timeout', 'unexpected_response'];
// Only as claude begins what it says of its own requests: a tool or a program can fail with the same codes.
const CONNECTION_WORDS = /^API Error: (?:Connection (?:error|refused|dropped|to the API)|Can't reach the API|Unable to connect|Request timed out|[^\n]*\b(?:ECONN[A-Z]+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EPIPE)\b)/i;
const NEVER_REACHED = /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EHOSTDOWN)\b/;
const DECLINED_WORDS = /safeguards flagged|violate our Usage Policy/i;

const isBusy = (status) => status === 408 || status === 429 || (status >= 500 && status <= 599);
const serviceEnd = ({ status = null, code = '', stop = '', text = '' }) => {
  if (stop === 'refusal' || DECLINED_WORDS.test(text)) return 'declined';
  if (isBusy(status)) return 'overloaded';
  if (status !== null) return '';
  return CONNECTION_CODES.includes(code) || CONNECTION_WORDS.test(text) ? 'network' : '';
};
const isNeverReached = (text) => NEVER_REACHED.test(text);
const INPUTS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
// null when one of them is missing
const tokensOf = (usage, names) => names.reduce((sum, name) => (sum !== null && Number.isFinite(usage?.[name]) && usage[name] >= 0 ? sum + usage[name] : null), 0);
const mayHideAnswer = ({ ended, text, retries, usage, answers, isAborted }) => {
  if (isAborted) return true;
  if (ended === 'overloaded') {
    const [counted, finished] = [tokensOf(usage, INPUTS), answers.reduce((sum, answer) => sum + (tokensOf(answer, INPUTS) ?? 0), 0)];
    return counted === null || counted > finished || !retries.every(({ status }) => isBusy(status));
  }
  return tokensOf(usage, [...INPUTS, 'output_tokens']) !== 0 || answers.length > 0 || !isNeverReached(text) || !retries.every(({ error }) => isNeverReached(error));
};

const MAX_REASON = 300;
const reasonOf = (text) => [...redact(String(text ?? '')).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, MAX_REASON).join('');

const MINUTE = 60 * 1000;
const PAUSES_MS = [1, 2, 5, 10, 20, 30, 60].map((minutes) => minutes * MINUTE);
const MAX_WAITS = 12; // about seven hours in all
const MAX_LOOKS = 28;
const pauseMs = (tries) => PAUSES_MS[Math.min(Math.max(tries, 1), PAUSES_MS.length) - 1];

module.exports = { WAITS, MAX_WAITS, MAX_LOOKS, serviceEnd, mayHideAnswer, reasonOf, pauseMs };
