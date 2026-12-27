// The one place where the tests start a real Chrome.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((file) => file && fs.existsSync(file));
// --use-mock-keychain: with a scratch HOME macOS finds no login keychain and shows a dialog on the desktop.
const startChrome = (profile) => {
  const chrome = spawn(CHROME, ['--headless=new', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });
  const keeper = spawn(process.execPath, [path.join(__dirname, 'chrome-keeper.js'), String(chrome.pid), String(process.pid)], { stdio: 'ignore', env: {} });
  chrome.once('exit', () => keeper.kill('SIGKILL'));
  return chrome;
};

// Kills Chrome and waits until it is gone. One that already ended never says 'exit' again, so it is not waited for; and no wait is for ever.
const stopChrome = (chrome, ms = 10000) => new Promise((resolve) => {
  if (chrome.exitCode !== null || chrome.signalCode !== null) { resolve(); return; }
  const done = () => { clearTimeout(timer); resolve(); };
  const timer = setTimeout(done, ms);
  chrome.once('exit', done);
  chrome.kill('SIGKILL');
});

module.exports = { CHROME, startChrome, stopChrome };
