// What the monitor asks the operating system about processes and ports. Only this folder starts `ps` and `lsof` (hooks/on-bash.sh calls
// `ps` too: it is what runs when node cannot). Every answer has a value for "not known", and a caller must stop nothing on that value.
module.exports = require('./posix');
