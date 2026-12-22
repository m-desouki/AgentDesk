// Stops with one line when Node.js is older than AgentDesk needs, instead of a SyntaxError or a failure somewhere later.
// Loaded before anything else, so this file (and the script that loads it) keeps to syntax that old versions can still read.
var REQUIRED_MAJOR = 20; // package.json "engines"

function nodeProblem(version) {
  var major = Number(String(version).replace(/^v/, '').split('.')[0]);
  return major >= REQUIRED_MAJOR ? '' : 'AgentDesk needs Node.js ' + REQUIRED_MAJOR + ' or newer; the `node` found here is ' + version + '. Install a newer one and check it with: node --version';
}

function requireNode() {
  var problem = nodeProblem(process.version);
  if (!problem) return;
  console.error('agentdesk: ' + problem);
  process.exit(1);
}

module.exports = { REQUIRED_MAJOR: REQUIRED_MAJOR, nodeProblem: nodeProblem, requireNode: requireNode };
