// node chrome-keeper.js <pid of a test's Chrome> <pid of the test file>: ends that Chrome and its children when the test file is gone; Chrome itself never
// looks. Started by chrome.js.
const { whenGone } = require('./ends-with-tests');

const [chrome, owner] = process.argv.slice(2).map(Number);
whenGone(owner, () => { try { process.kill(-chrome, 'SIGKILL'); } catch { /* it ended */ } process.exit(); });
