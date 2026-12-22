const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'plugin', 'commands');

test('a command is allowed only the agentdesk calls it names, never every shell command', () => {
  for (const file of fs.readdirSync(DIR)) {
    const text = fs.readFileSync(path.join(DIR, file), 'utf8');
    const rules = /^allowed-tools: (.+)$/m.exec(text)[1].split(', ');
    const own = path.basename(file, '.md');
    for (const rule of rules) assert.match(rule, /^Bash\((agentdesk|node "\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/agentdesk") [a-z]/, `${file}: ${rule}`);
    assert.ok(rules.some((rule) => rule.startsWith(`Bash(agentdesk ${own}`)), `${file} allows its own command`);
  }
});

test('a command line on the plugin page gives the full command and is short enough to be read whole', () => {
  for (const file of fs.readdirSync(DIR)) {
    const text = fs.readFileSync(path.join(DIR, file), 'utf8');
    const line = /^description: "(.+)"$/m.exec(text)[1];
    assert.ok(line.length <= 58, `${file}: ${line.length} characters`);
    assert.ok(line.startsWith(`Type /agentdesk:${path.basename(file, '.md')} `), `${file} gives the full command`);
  }
});
