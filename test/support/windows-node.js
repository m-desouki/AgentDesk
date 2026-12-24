// Runs one of the plugin's hook scripts as node on Windows would, on a disk that a test made: node windows-node.js <disk> <script> [argument].
const { windowsDisk } = require('./windows-disk');

const [base, script, ...rest] = process.argv.slice(2);
const disk = windowsDisk(null, { at: base });
process.argv = [process.argv[0], script, ...rest];
disk.load(`../hooks/${script.split('/').pop()}`, { isMain: true });
