'use strict';
// The numbers of the «Whole project» panel on the Agents tab: counted over the whole project, not since midnight. Pure: every input is
// handed in. The token shares are worked out by the page from the usage summary's `all` period.
//   gatesPassed / gatesFailed   the gate counter (lib/gate-tally.js), counted since gatesSince; null before it started
//   decisionsClosed             closed decisions of backlog/decisions plus every file of backlog/archive/decisions (an id in both counts once)
//   agents                      rows of agents.json and of the day archives (state/archive/agents-before-*.json) that are agents:
//                               not a job row (job-*, deploy-*, *-wait, kind "job"); the archives are counted by the server once per archive run
//   since                       when the project started being counted (the usage summary's activatedAt), else gatesSince
const { isJobRow } = require('./today');

const isAgentRow = (id, row) => Boolean(row) && typeof row === 'object' && !isJobRow(String(row.id || id)) && row.kind !== 'job';
const countAgentRows = (rows) => Object.entries(rows && typeof rows === 'object' ? rows : {}).filter(([id, row]) => isAgentRow(id, row)).length;

// decisions: the server's list ({ id, open }); archived: the archive folder's entries, each its decision id or, with none, its file name.
const closedDecisionCount = (decisions = [], archived = []) => {
  const live = new Set(decisions.map((decision) => String(decision && decision.id).toLowerCase()));
  const closed = decisions.filter((decision) => decision && decision.open === false).length;
  const archivedOnly = new Set(archived.map((entry) => String(entry).toLowerCase()).filter((entry) => !live.has(entry)));
  return closed + archivedOnly.size;
};

const projectTotals = ({ tally = null, decisions = [], archivedDecisions = [], agents = {}, archivedAgents = 0, installedAt = '' } = {}) => ({
  since: (Number.isFinite(Date.parse(installedAt || '')) && installedAt) || (tally ? tally.since : ''),
  gatesSince: tally ? tally.since : '',
  gatesPassed: tally ? tally.passed : null,
  gatesFailed: tally ? tally.failed : null,
  decisionsClosed: closedDecisionCount(decisions, archivedDecisions),
  agents: countAgentRows(agents) + (Number.isInteger(archivedAgents) && archivedAgents > 0 ? archivedAgents : 0),
});

module.exports = { projectTotals, countAgentRows, closedDecisionCount, isAgentRow };
