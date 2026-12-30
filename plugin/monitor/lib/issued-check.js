// Which of these request ids did the running monitor server write? Used by the button watcher and the session hooks, so
// a line that another process appended to requests.jsonl is never shown to the coordinator as the owner's click.
// Resolves { known: Set, requests } or { unreachable: reason, cause }. cause: 'refused' (no connection: nothing listens, or this
// command cannot reach the port, as in a Linux command sandbox), 'timeout' or 'answer' (an answer that is not the expected one).
// lib/watch-blocked.js tells the first apart. An answer that breaks off is one too (lib/http-answer.js): the watcher waits for this
// before its next look. No outside dependencies.
const { getAnswer } = require('./http-answer');

const unreachable = (reason, cause) => ({ unreachable: reason, cause });
const answerOf = ({ status, body }) => {
  try {
    const answer = JSON.parse(body);
    if (status === 200 && Array.isArray(answer.known) && answer.requests && typeof answer.requests === 'object') return { known: new Set(answer.known), requests: answer.requests };
    return unreachable('the monitor server is an older version', 'answer');
  } catch { return unreachable('the monitor server gave no answer', 'answer'); }
};
const failureOf = (error) => {
  if (error.code === 'ETIMEDOUT') return unreachable('the monitor server did not answer', 'timeout');
  if (error.hasBegun || error.code === 'ETOOBIG') return unreachable('the monitor server gave no answer', 'answer');
  return unreachable('the monitor server is not running', 'refused');
};

const askIssued = (port, ids, timeoutMs = 1500) => getAnswer(
  { host: '127.0.0.1', port, path: `/api/requests/issued?ids=${ids.join(',')}`, timeout: timeoutMs, headers: { Host: `127.0.0.1:${port}` } },
  { deadlineMs: timeoutMs },
).then(answerOf, failureOf);

module.exports = { askIssued };
