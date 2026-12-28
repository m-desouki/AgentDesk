// What claude runs as its apiKeyHelper in a run on Console credit: asks the monitor's server for the key (key-channel.js) and prints it
// for claude to read. The last argument: the port. key-channel.js hands over these words and those of no-debugger.js, not the files. Everybody
// else who starts this gets nothing: the server looks whose process it is.
const { debuggerOpen } = require('./no-debugger'); // first: this process holds the key for a moment
const net = require('net');

const WAIT_MS = 63000; // for one answer: longer than the server takes for its looks (LOOK_ALL_MS) and for sending (key-channel.js)
const TRY_MS = 11000; // others can fill the places at the port, each for as long as one look: until then it asks again
const PAUSE_MS = 250;
const MAX_ANSWER = 1024;

const fail = (why) => { process.stderr.write(`the monitor gave no key: ${why}\n`); process.exit(1); };
const port = Number(process.argv.at(-1));
if (debuggerOpen()) fail('a debugger is open');
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('no port');

const began = Date.now();
const ask = () => {
  let text = '';
  const connection = net.connect({ host: '127.0.0.1', port });
  connection.setEncoding('utf8').setTimeout(WAIT_MS, () => fail('no answer'));
  connection.on('error', (error) => { if (error.code === 'ECONNREFUSED') fail('no connection'); }); // nobody listens there any more
  connection.on('data', (chunk) => { text += chunk; if (text.length > MAX_ANSWER) fail('no key'); });
  connection.on('close', () => {
    if (/^sk-ant-[A-Za-z0-9_-]+\n$/.test(text)) process.stdout.write(text);
    else if (Date.now() - began > TRY_MS) fail('refused');
    else setTimeout(ask, PAUSE_MS);
  });
};
ask();
