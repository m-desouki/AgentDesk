// One GET of a monitor server that always ends (TASK-675). An answer that breaks off after its headers emits nothing on the request,
// and on the response only to who listens: without that the promise never settles and the command ends in silence with status 0.
// No dependencies.
const http = require('http');

const MAX_BYTES = 16 * 1024 * 1024;
const noAnswer = (code, message) => Object.assign(new Error(message), { code });

// Resolves { status, body } for a complete answer. Rejects with the request's own error (code ECONNREFUSED, ...), or with code
// ECONNRESET (broke off; hasBegun: after its headers), ETIMEDOUT (silent for options.timeout, or not complete after deadlineMs) or ETOOBIG.
const getAnswer = (options, { deadlineMs, maxBytes = MAX_BYTES } = {}) => new Promise((resolve, reject) => {
  let isOver = false;
  let deadline = null;
  const settle = (done, value) => { isOver = true; clearTimeout(deadline); done(value); };
  const lose = (error) => { if (isOver) return; settle(reject, error); request.destroy(); };
  const broken = () => lose(Object.assign(noAnswer('ECONNRESET', 'the monitor stopped answering'), { hasBegun: true }));
  const slow = () => lose(noAnswer('ETIMEDOUT', 'the monitor did not answer in time'));
  const request = http.get(options, (response) => {
    let body = '';
    let size = 0;
    response.setEncoding('utf8');
    response.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) return lose(noAnswer('ETOOBIG', 'the answer is too large'));
      body += chunk;
    });
    response.on('end', () => { if (!isOver) settle(resolve, { status: response.statusCode, body }); });
    for (const event of ['error', 'aborted', 'close']) response.on(event, broken);
  });
  deadline = setTimeout(slow, deadlineMs ?? (options.timeout || 10000) * 2);
  request.on('timeout', slow);
  request.on('error', lose);
});

module.exports = { getAnswer };
