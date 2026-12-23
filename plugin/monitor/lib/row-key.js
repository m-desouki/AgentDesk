// The row key: "r-" and 8 hex digits, the short name with which an agent finds its own row again when it reports progress.
//   rowKeyOf(toolUseId)   of a launch: known before its agent starts, so it can go into the agent's prompt; kept on the row (rowKey)
//   agentKeyOf(agentId)   of the agent itself: known when it starts, never written anywhere. It finds the row that has this agent id, so
//                         agents that start together cannot be mixed up, whichever launch each of them turns out to be
const crypto = require('crypto');

const keyOf = (text) => `r-${crypto.createHash('sha1').update(text).digest('hex').slice(0, 8)}`;
const rowKeyOf = (toolUseId) => keyOf(String(toolUseId));
const agentKeyOf = (agentId) => keyOf(`agent:${agentId}`);

module.exports = { rowKeyOf, agentKeyOf };
