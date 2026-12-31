// An agent's runs, kept across resumes (TASK-680). A resume (SendMessage) starts the row's clock again (startedAt), which is what
// the page shows. What that would lose stays on the row for the learned times:
//   firstStartedAt, guessMs   the first start and the guess it was launched with
//   legs                      every run before the current one: { startedAt, ms, status, resume, waited? }
// The current run is the row itself: a resume when the row has `resumes`. Pure: no files.
const MAX_LEGS = 20; // the first is the one that is read; the rest are the latest ones
const capped = (legs) => (legs.length > MAX_LEGS ? [legs[0], ...legs.slice(1 - MAX_LEGS)] : legs);
const isResumed = (row) => Number(row.resumes) > 0;

const legOf = (row) => ({
  startedAt: row.startedAt,
  ms: new Date(row.endedAt || row.updatedAt) - new Date(row.startedAt),
  status: row.status,
  resume: isResumed(row),
  ...(row.hasWaited === true ? { waited: true } : {}),
});

// What a resumed row keeps of the run that ended. A row resumed before this was kept has lost its first start and guess.
const carriedOf = (past) => {
  const firstStartedAt = past.firstStartedAt || (isResumed(past) ? '' : past.startedAt);
  const guessMs = past.guessMs || (isResumed(past) ? 0 : past.expectedMs);
  return { ...(firstStartedAt ? { firstStartedAt } : {}), ...(guessMs ? { guessMs } : {}), legs: capped([...(Array.isArray(past.legs) ? past.legs : []), legOf(past)]) };
};

// The one run a usual time may learn from: the first. A resume is only the rest of a job. null when the row no longer has it.
const firstRunOf = (row) => {
  if (!isResumed(row)) return row.startedAt && (row.endedAt || row.updatedAt) ? legOf(row) : null;
  const first = Array.isArray(row.legs) ? row.legs[0] : null;
  return first && !first.resume ? first : null;
};

module.exports = { carriedOf, firstRunOf };
