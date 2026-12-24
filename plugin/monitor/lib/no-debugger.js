// A program that holds the Console key must not let another program open its debugger: a debugger reads all of its memory.
// Load this before anything else in such a program (server.js, credit-key.js): on macOS and Linux a signal opens the debugger of a
// Node.js program that does not listen for it. The listener is only there a moment after the start, so a debugger can still be open by
// then, and Windows has another way to open one: whoever is about to take a key asks debuggerOpen() first and takes none.
//   NO_DEBUGGER      options for `node` that turn the signal off from the start, for whoever starts such a program. [] where this Node has none
//   debuggerOpen()   can this process be read through a debugger now, or was it started so that a signal writes its memory to a file
const NO_DEBUGGER = ['--disable-sigusr1'].filter((option) => process.allowedNodeEnvironmentFlags.has(option));

if (process.platform !== 'win32') process.on('SIGUSR1', () => {});

const inspectorUrl = () => { try { return require('inspector').url(); } catch { return undefined; } }; // a Node without a debugger
const MEMORY_TO_FILE = /--heapsnapshot[-_]signal/;
const debuggerOpen = () => Boolean(inspectorUrl()) || MEMORY_TO_FILE.test([...process.execArgv, process.env.NODE_OPTIONS || ''].join(' '));

module.exports = { NO_DEBUGGER, debuggerOpen };
