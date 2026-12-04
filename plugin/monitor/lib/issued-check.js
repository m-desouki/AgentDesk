// Which of these request ids did the running monitor server write? Used by the button watcher and the session hooks, so
// a line that another process appended to requests.jsonl is never shown to the coordinator as the owner's click.
// Resolves { known: Set, requests } or { unreachable: reason }. No dependencies.
const http = require('http');

const askIssued = (port, ids, timeoutMs = 1500) => new Promise((resolve) => {
  const request = http.get({ host: '127.0.0.1', port, path: `/api/requests/issued?ids=${ids.join(',')}`, timeout: timeoutMs, headers: { Host: `127.0.0.1:${port}` } }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => {
      try {
        const answer = JSON.parse(body);
        if (response.statusCode === 200 && Array.isArray(answer.known) && answer.requests && typeof answer.requests === 'object') resolve({ known: new Set(answer.known), requests: answer.requests });
        else resolve({ unreachable: 'the monitor server is an older version' });
      } catch { resolve({ unreachable: 'the monitor server gave no answer' }); }
    });
  });
  // a hard deadline too: the socket timeout only measures idle time
  const deadline = setTimeout(() => { request.destroy(); resolve({ unreachable: 'the monitor server did not answer' }); }, timeoutMs);
  request.on('close', () => clearTimeout(deadline));
  request.on('timeout', () => { request.destroy(); resolve({ unreachable: 'the monitor server did not answer' }); });
  request.on('error', () => resolve({ unreachable: 'the monitor server is not running' }));
});

module.exports = { askIssued };
