// server.js as the credit host loads it (credit-host.js): the same code that reads the tasks, the pause and the owner's open clicks for the
// page, without the page. It then listens nowhere, answers nobody, writes no token and no file, and has no say over the process.
// Set in memory by the host alone, before it loads server.js: no variable and no file reaches it.
//   isReader     server.js only reads
//   makeCredit   what it makes the work on Console credit with: the host's own (options as in lib/credit-service.js)
module.exports = { isReader: false, makeCredit: null };
