// The one place where the tests start a real Chrome.
const fs = require('fs');
const { spawn } = require('child_process');

const CHROME = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((file) => file && fs.existsSync(file));
// --use-mock-keychain: with a scratch HOME macOS finds no login keychain and shows a dialog on the desktop.
const startChrome = (profile) => spawn(CHROME, ['--headless=new', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' });

module.exports = { CHROME, startChrome };
