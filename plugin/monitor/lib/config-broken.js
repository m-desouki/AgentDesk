// What a hook says when the project's .claude/monitor.json exists but cannot be used (not JSON, a bad field). Before 0.2.42
// such a file switched every hook off without a word: hooks.log lives in the state folder the broken file names, so the
// failure was written nowhere, and the coordinator recorded nothing for hours without knowing why. No outside dependencies.
const { MonitorConfigError, bindingHint } = require('./config');
const { redact } = require('./redact');
const { inQuotes } = require('./plain-name');
const { cliCommand, bindingWays } = require('./cli-command');

const MAX_REASON = 500; // room for two full paths and what to do

// A broken file, as opposed to a project with no monitor at all (NO_CONFIG), which the hooks must keep ignoring.
const isBrokenConfig = (error) => error instanceof MonitorConfigError && error.code !== 'NO_CONFIG';

// One line: the parser's own message, masked (a config can hold a gate command with a token in it) and cut short.
const brokenConfigReason = (error) => {
  const chars = [...redact(String(error && error.message).replace(/\s+/g, ' ').trim())];
  return chars.length > MAX_REASON ? `${chars.slice(0, MAX_REASON - 1).join('')}…` : chars.join('');
};

// The reason can quote the file, and a cloned repository brings its own: it is shown as a quotation, never as words of the plugin.
const quotedReason = (error) => inQuotes(brokenConfigReason(error), MAX_REASON);
const linkText = (error) => `AgentDesk: this project's state folder holds a link, so the monitor records nothing (no agent rows, no job rows, no reminders) until it is gone. The config file itself is fine. What was found: ${quotedReason(error)}. Tell the owner.`;

const brokenConfigText = (error) => (error.code === 'STATE_LINK' ? linkText(error) : error.code === 'BINDING' ? `AgentDesk: ${quotedReason(error)}. Nothing of this session is recorded on any monitor until that is settled (it was not moved to another one by itself). Tell the owner. ${bindingWays()}.` : `AgentDesk: this project's .claude/monitor.json is broken, so the monitor records nothing (no agent rows, no job rows, no reminders) until it is fixed. The error: ${quotedReason(error)}. Tell the owner, or fix the file and check it with \`${cliCommand('status')}\`.`);

// The same for a command. "No monitor here" is the plugin's own sentence, with a command to copy; every other reason can quote the file.
const configErrorText = (error) => (error.code === 'NO_CONFIG' ? error.message : `the monitor cannot be used: ${quotedReason(error)}${bindingHint(error)}`);

// stderr: the harness keeps it in its debug log; the hook still exits 0 and never blocks.
const reportBrokenConfig = (hookName, eventName, error) => {
  try { process.stderr.write(`${hookName} ${eventName}: ${brokenConfigReason(error)}\n`); } catch { /* nowhere left to report */ }
};

module.exports = { isBrokenConfig, brokenConfigReason, brokenConfigText, configErrorText, reportBrokenConfig };
