// Preload for a test: the server asks for private files as on Windows, and there it cannot be shown who may read them (AGENTDESK_TEST_PROVEN=1: it can).
const fs = require('fs');
const files = require('../../plugin/monitor/lib/platform/files');

Object.assign(files, {
  isWindows: true,
  isPrivate: () => true,
  privateFolder: (dir) => fs.mkdirSync(dir, { recursive: true }),
  writePrivate: (file, text) => {
    if (process.env.AGENTDESK_TEST_PROVEN !== '1') throw Object.assign(new Error('it cannot be shown that only this Windows user can use it'), { code: 'ENOTPRIVATE' });
    fs.writeFileSync(file, text);
  },
});
