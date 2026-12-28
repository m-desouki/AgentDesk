// The one place where the tests start a real Chrome.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((file) => file && fs.existsSync(file));
// --use-mock-keychain: with a scratch HOME macOS finds no login keychain and shows a dialog on the desktop. flags: more for this Chrome.
const startChrome = (profile, flags = []) => {
  const chrome = spawn(CHROME, ['--headless=new', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', ...flags, 'about:blank'], { stdio: 'ignore', detached: true });
  const keeper = spawn(process.execPath, [path.join(__dirname, 'chrome-keeper.js'), String(chrome.pid), String(process.pid)], { stdio: 'ignore', env: {}, detached: true });
  chrome.once('exit', () => keeper.kill('SIGKILL'));
  return chrome;
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Chrome leads a process group of its own (detached), so its children are reached and seen through it. False: nothing is left in it.
const signalGroup = (pid, signal) => { if (!pid) return false; try { process.kill(-pid, signal); return true; } catch { return false; } };

// Kills Chrome with its children and waits until they are gone: a child writes to the profile after Chrome itself ended. A Chrome that
// already ended never says 'exit' again, so that is not waited for; and no wait is for ever.
const stopChrome = async (chrome, ms = 10000) => {
  const until = Date.now() + ms;
  const ended = chrome.exitCode !== null || chrome.signalCode !== null;
  const exit = ended ? null : new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    chrome.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  signalGroup(chrome.pid, 'SIGKILL');
  if (!ended) chrome.kill('SIGKILL');
  await exit;
  while (signalGroup(chrome.pid, 0) && Date.now() < until) await pause(20);
};

// A writer that left the group may still add a file while the folder is removed; rmSync's own maxRetries was not enough on Linux.
const removeDir = async (dir, ms = 10000) => {
  const until = Date.now() + ms;
  for (;;) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (e) {
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(e.code) || Date.now() >= until) throw e;
    }
    await pause(100);
  }
};

// The end of every test that made a profile: Chrome first, then the folder that holds the profile.
const closeChrome = async (chrome, dir) => { await stopChrome(chrome); await removeDir(dir); };

module.exports = { CHROME, startChrome, stopChrome, removeDir, closeChrome };
