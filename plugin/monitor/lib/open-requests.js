// Splits the owner's open button requests into fresh ones and stale ones. No dependencies.
// A request left "picked" long after the coordinator started on it is usually finished work nobody closed; reporting it
// to the owner as pending is wrong, so it is listed apart, with its age and a reminder to check first.
const HOUR_MS = 3600 * 1000;
const DEFAULT_STALE_AFTER_HOURS = 6;
const STALE_HINT = 'check whether this is already done before reporting it; close it with monitor_request_close';

// Latest line per id wins, merged over the earlier lines of that id. Unreadable lines are skipped.
const latestRequests = (text) => {
  const byId = new Map();
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row && typeof row.id === 'string') byId.set(row.id, { ...(byId.get(row.id) || {}), ...row });
  }
  return [...byId.values()];
};

// Hours since the request last changed state (when it was picked, for a picked one), one decimal, never negative.
const ageHours = (row, now) => {
  const since = Date.parse(row.at || row.createdAt || '');
  if (Number.isNaN(since)) return null;
  return Math.round(Math.max(0, now - since) / HOUR_MS * 10) / 10;
};

// An unanswered request (pending, or picked and never closed) older than staleAfterHours no longer blocks its card: the page
// enables the button again and the server accepts a new click, closing the old request as superseded.
const isStaleRequest = (row, now = Date.now(), staleAfterHours = DEFAULT_STALE_AFTER_HOURS) => {
  const age = ageHours(row, now);
  return age !== null && age >= staleAfterHours;
};

const splitOpenRequests = (rows, { now = Date.now(), staleAfterHours = DEFAULT_STALE_AFTER_HOURS } = {}) => {
  const openRequests = [];
  const staleRequests = [];
  for (const row of rows) {
    if (!row.type || !['pending', 'picked'].includes(row.status)) continue;
    const age = ageHours(row, now);
    const entry = { ...row, ageHours: age };
    if (row.status === 'picked' && age !== null && age >= staleAfterHours) staleRequests.push({ ...entry, hint: STALE_HINT });
    else openRequests.push(entry);
  }
  return { openRequests, staleRequests };
};

module.exports = { isStaleRequest, ageHours, latestRequests, splitOpenRequests, DEFAULT_STALE_AFTER_HOURS, STALE_HINT };
