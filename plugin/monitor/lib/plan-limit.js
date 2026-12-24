// When the usage limit of the owner's plan was reached, when it resets and when it was over: <state>/plan-limit.json
//   { limits: { "<kind>": { reachedAt, lastSeenAt, resetsAt, overAt, overBy } }, unrecognised: [{ shape, count, firstAt, lastAt }] }
// The last one of each kind. A record only: nothing is started, stopped or held back by it. No dependencies outside this folder.
//
//   kind       '5-hour', 'weekly'; 'opus', 'sonnet' are limits of that model family and not of the whole plan
//   resetsAt   null when the message gave no time that can be read; nothing is guessed then
//   overBy     'turn' (a turn that began after the limit ended well), 'resumed' (Claude Code went on by itself), 'time' (the reset has passed),
//              'age' (nothing was heard, and no limit of that kind lasts longer)
//
// Claude Code says it in one place that a hook can see: StopFailure with error "rate_limit", for a session and for an agent, and only
// in the words of the message. A short refusal of the API has the same error and other words. The texts were taken from Claude Code
// 2.1.355 against a stand-in for the API. Words that are not known are never counted as a limit; their shape is kept, so that a
// changed wording can be seen: only of a line about a limit, usage, a quota or an allowance, only the words of VOCABULARY, everything else as "?" or "#".
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readStateJsonOr } = require('./state-file');
const { updateJson, appendFeedLine } = require('./safe-write');
const { translate } = require('./i18n-safe');

const FILE = 'plan-limit.json';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SLACK_MS = 2 * MINUTE_MS; // the message cuts the time down to the minute, and Claude Code itself waits a little longer
const JUST_PASSED_MS = 10 * MINUTE_MS;
const WINDOW_MS = 5.5 * HOUR_MS; // a 5-hour limit resets no later than this
const FARTHEST_MS = 8 * DAY_MS;
const longestOf = (kind) => (kind === '5-hour' ? WINDOW_MS : FARTHEST_MS);
const MAX_COUNT = 999;
const MAX_SHAPES = 5;
const KINDS = { '5-hour': '5-hour', session: '5-hour', weekly: 'weekly', opus: 'opus', sonnet: 'sonnet' };
const WHOLE_PLAN = ['5-hour', 'weekly'];

const REACHED = /^You['\u2019]ve hit your (5-hour|session|weekly|opus|sonnet) limit\s*(?:\u00b7|\.?$)/i;
const ORDINARY = /\(not your usage limit\)|Request rejected \(429\)/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const RESETS = /\bresets (?:([a-z]{3}) (?:(\d{1,2})(?:, (\d{4}))? at |(?:at )?))?(\d{1,2})(?::(\d{2}))?(?: ?(am|pm))?(?![\w:])(?: \(([\w+/-]{1,64})\))?/i;
const firstLine = (message) => (typeof message === 'string' ? message : '').slice(0, 400).split('\n')[0].trim();

// ---- the reset time ----
const partsIn = (zone, ms) => {
  const format = new Intl.DateTimeFormat('en-US', { ...(zone ? { timeZone: zone } : {}), calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  return Object.fromEntries(format.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
};
const wallClock = ({ year, month, day, hour, minute, second = 0 }) => Date.UTC(year, month - 1, day, hour, minute, second);
// The moment a clock in that zone shows this. Looked at twice, because the zone's distance to UTC can change in between (summer time).
const momentOf = (zone, wall) => {
  const wanted = wallClock(wall);
  const distance = (ms) => wallClock(partsIn(zone, ms)) - Math.floor(ms / 1000) * 1000;
  return wanted - distance(wanted - distance(wanted));
};
// Milliseconds, in the past too, or null. Without a day it is the next time the clock shows it, unless it was a moment ago, or is
// farther away than this limit can be: then the time has passed already.
const resetOf = (message, kind, now) => {
  const found = RESETS.exec(firstLine(message));
  if (!found) return null;
  const [, word = '', date, givenYear, hourText, minuteText, half, zone] = found;
  if (!half && !minuteText) return null;
  const minute = Number(minuteText || 0);
  const isHourGood = half ? Number(hourText) >= 1 && Number(hourText) <= 12 : Number(hourText) <= 23;
  if (!isHourGood || minute > 59) return null;
  const hour = half ? (Number(hourText) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(hourText);
  try {
    const today = partsIn(zone, now);
    const at = (days) => momentOf(zone, { ...today, day: today.day + days, hour, minute, second: 0 });
    let moment;
    if (date) {
      const month = MONTHS.indexOf(word.toLowerCase()) + 1;
      if (!month || !Number(date) || Number(date) > new Date(Date.UTC(2024, month, 0)).getUTCDate()) return null;
      const years = givenYear ? [Number(givenYear)] : [today.year - 1, today.year, today.year + 1];
      [moment] = years.map((year) => momentOf(zone, { year, month, day: Number(date), hour, minute })).sort((a, b) => Math.abs(a - now) - Math.abs(b - now));
    } else if (word) {
      const day = DAYS.indexOf(word.toLowerCase());
      if (day < 0) return null;
      const ahead = (day - new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 7) % 7;
      moment = at(ahead);
      if (moment < now - JUST_PASSED_MS) moment = at(ahead + 7);
    } else {
      const times = [at(-1), at(0), at(1)];
      const next = times.find((ms) => ms > now);
      const last = times.findLast((ms) => ms <= now);
      moment = now - last <= JUST_PASSED_MS || (kind === '5-hour' && next - now > WINDOW_MS) ? last : next;
    }
    return moment - now > FARTHEST_MS ? null : moment;
  } catch { return null; } // a zone this computer does not know
};

// ---- what is kept of words that are not known ----
const VOCABULARY = new Set(`a about above account again all allowance an and api are at available back been before cannot claude code continue continues continuing
  could credits current daily day days error exceeded extra fable five for free further from full future had haiku has have hit hour hourly hours in is it its later
  left limit limited limiting limits max maximum message messages minute minutes model models month monthly more no not now of on or opus out over
  per plan please plus pro quota rate reached rejected request requests reset resets restart resume retry run seven server session
  sessions soon spend spending subscription switch team temporarily temporary the then this to today tokens tomorrow too try until up upgrade usage
  use used very wait waiting week weekly when will window with you your you've
  am pm jan feb mar apr may jun jul aug sep oct nov dec sun mon tue wed thu fri sat`.split(/\s+/));
const ABOUT_LIMITS = /\b(?:limits?|usage|quota|allowance)\b/i;
const isShape = (text) => text.length <= 400 && ABOUT_LIMITS.test(text) && text.split(' ').every((word) => ['?', '#', '\u00b7'].includes(word) || VOCABULARY.has(word));
const shapeOf = (message) => {
  const words = firstLine(message).match(/[\p{L}\p{M}\p{N}'\u2019]+|\u00b7/gu) || [];
  const known = words.map((word) => { const plain = word.toLowerCase().replace(/\u2019/g, "'"); return plain === '\u00b7' || VOCABULARY.has(plain) ? plain : /^\d+(?:am|pm)?$/.test(plain) ? '#' : '?'; });
  return known.filter((word, i) => word !== '?' || known[i - 1] !== '?').slice(0, 30).join(' ');
};

// ---- the record ----
const ENDINGS = ['turn', 'resumed', 'time', 'age'];
const iso = (ms) => new Date(ms).toISOString();
const fileOf = (stateDir) => path.join(stateDir, FILE);
const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const timeOf = (value) => { const ms = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isNaN(ms) ? null : iso(ms); };
// A time in the future is now. One minute is let pass: another session may have written while this one waited for the lock.
const pastOf = (value, now) => { const text = timeOf(value); return text && Date.parse(text) > now + MINUTE_MS ? iso(now) : text; };
const earliest = (...times) => iso(Math.min(...times));
// What the file says, read with care: a kind that is not known, or one without its time, is left out, and no time is farther away than it can be.
const limitOfFile = (limit, now) => {
  const reachedAt = pastOf(limit.reachedAt, now);
  const resetsAt = timeOf(limit.resetsAt);
  return { reachedAt, lastSeenAt: pastOf(limit.lastSeenAt, now) || reachedAt, resetsAt: resetsAt && earliest(Date.parse(resetsAt), Date.parse(reachedAt) + FARTHEST_MS),
    overAt: pastOf(limit.overAt, now), overBy: ENDINGS.includes(limit.overBy) ? limit.overBy : '' };
};
const limitsIn = (record, now) => Object.entries(isPlain(record?.limits) ? record.limits : {}).filter(([kind, limit]) => Object.values(KINDS).includes(kind) && isPlain(limit) && timeOf(limit.reachedAt))
  .map(([kind, limit]) => [kind, limitOfFile(limit, now)]);
const countOf = (value) => (Number.isFinite(value) ? Math.min(MAX_COUNT, Math.max(1, Math.trunc(value))) : 1);
const shapesIn = (record, now) => (Array.isArray(record?.unrecognised) ? record.unrecognised : []).filter((one) => isPlain(one) && typeof one.shape === 'string' && timeOf(one.lastAt) && isShape(one.shape)).slice(0, MAX_SHAPES)
  .map(({ shape, count, firstAt, lastAt }) => ({ shape, count: countOf(count), firstAt: pastOf(firstAt, now) || pastOf(lastAt, now), lastAt: pastOf(lastAt, now) }));
const isOpen = (limit) => !limit.overAt;
const lastSeen = (limit) => Date.parse(limit.lastSeenAt);
const resetDue = (limit) => (limit.resetsAt ? Math.max(Date.parse(limit.resetsAt), lastSeen(limit)) + SLACK_MS : Infinity);
// When a limit counts as over though nothing was heard: its reset time, or its age when that comes first.
const endOf = (kind, limit) => {
  const [reset, age] = [resetDue(limit), Date.parse(limit.reachedAt) + longestOf(kind)];
  return reset <= age ? { at: reset, by: 'time' } : { at: age, by: 'age' };
};

const sayTime = (language, ms, now) => {
  const day = new Date(ms).toDateString() === new Date(now).toDateString() ? {} : { day: 'numeric', month: 'long' };
  return new Date(ms).toLocaleString(translate(language, 'locale'), { ...day, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
};
const post = (config, { kind, isReached, resetsAt }, now) => {
  const limit = translate(config.language, 'planLimit.kinds')[kind];
  let text = translate(config.language, 'planLimit.feed.over', { limit });
  if (isReached) text = translate(config.language, 'planLimit.feed.reachedNoTime', { limit });
  if (isReached && resetsAt) text = translate(config.language, 'planLimit.feed.reached', { limit, when: sayTime(config.language, Date.parse(resetsAt), now) });
  try { appendFeedLine(path.join(config.stateDir, 'feed.jsonl'), { id: crypto.randomBytes(6).toString('hex'), at: iso(now), kind: isReached ? 'warn' : 'info', ref: '', text }); } catch { /* the feed is best effort */ }
};
// Changes the record under its lock, and then says on the feed what changed: whoever made the change says it, so it is said once.
const change = (config, now, work) => {
  const news = [];
  updateJson(fileOf(config.stateDir), (stored) => {
    const limits = Object.fromEntries(limitsIn(stored, now));
    const close = (isOver, endingOf) => {
      for (const [kind, limit] of Object.entries(limits)) if (isOpen(limit) && isOver(kind, limit)) { const { at, by } = endingOf(kind, limit); Object.assign(limit, { overAt: iso(at), overBy: by }); news.push({ kind }); }
    };
    close((kind, limit) => endOf(kind, limit).at <= now, endOf);
    const record = { limits, unrecognised: shapesIn(stored, now) };
    work(record, news, close);
    return record;
  }, {}, { onCorrupt: 'reset' });
  for (const one of news) post(config, one, now);
};

// StopFailure, of the session or of an agent.
const noteFailure = (config, event, now = Date.now()) => {
  if (event.error !== 'rate_limit') return;
  const message = firstLine(event.last_assistant_message);
  const found = REACHED.exec(message);
  if (!found && (!ABOUT_LIMITS.test(message) || ORDINARY.test(message))) return;
  const kind = found ? KINDS[found[1].toLowerCase()] : '';
  const reset = found ? resetOf(message, kind, now) : null;
  change(config, now, (record, news) => {
    if (reset === null) {
      const shape = shapeOf(message);
      const shapes = record.unrecognised;
      const same = shapes.find((one) => one.shape === shape);
      const next = { shape, count: countOf((same?.count || 0) + 1), firstAt: same?.firstAt || iso(now), lastAt: iso(now) };
      record.unrecognised = [next, ...shapes.filter((one) => one !== same)].slice(0, MAX_SHAPES);
    }
    if (!kind) return;
    const before = record.limits[kind];
    const isAgain = Boolean(before) && isOpen(before);
    // It names a reset that is over: the end of a limit that was noted already, or an old message. Opening it again would say reached and
    // over on the feed at every try.
    if (!isAgain && reset !== null && reset + SLACK_MS <= now) return;
    const resetsAt = reset === null ? (isAgain && before.resetsAt) || null : iso(reset);
    record.limits[kind] = { reachedAt: isAgain ? before.reachedAt : iso(now), lastSeenAt: iso(isAgain ? Math.max(now, lastSeen(before)) : now), resetsAt, overAt: null, overBy: '' };
    if (!isAgain) news.push({ kind, isReached: true, resetsAt });
  });
};

// A cheap look first: at the end of a turn there is almost never a limit to close.
const openLimits = (stateDir, now) => (fs.existsSync(fileOf(stateDir)) ? limitsIn(readStateJsonOr(fileOf(stateDir), null), now).filter(([, limit]) => isOpen(limit)) : []);
const closeWhere = (config, now, overBy, isOver) => {
  if (!openLimits(config.stateDir, now).some(([kind, limit]) => isOver(kind, limit))) return;
  change(config, now, (_record, _news, close) => close(isOver, () => ({ at: now, by: overBy })));
};
// A session that pays in another way says nothing about the plan.
const PAID_OTHERWISE = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
// A turn, of the session or of an agent, ended well. beganAt: when it began; one that began before the limit was last met proves nothing.
const noteTurnEnd = (config, { beganAt, model }, { now = Date.now(), env = process.env } = {}) => {
  const began = Date.parse(timeOf(beganAt) || '');
  if (Number.isNaN(began) || PAID_OTHERWISE.some((name) => env[name])) return;
  closeWhere(config, now, 'turn', (kind, limit) => began > lastSeen(limit) && (WHOLE_PLAN.includes(kind) || (typeof model === 'string' ? model : '').toLowerCase().includes(kind)));
};
const noteResumed = (config, now = Date.now()) => closeWhere(config, now, 'resumed', (kind) => WHOLE_PLAN.includes(kind));
// The server looks once a minute. A time in the future is written back as now, or it would be now at every look and the limit would never age.
const isAhead = (limit, now) => [limit?.reachedAt, limit?.lastSeenAt].some((value) => pastOf(value, now) !== timeOf(value));
const closeDue = (config, now = Date.now()) => {
  const open = openLimits(config.stateDir, now);
  if (!open.length) return;
  const stored = readStateJsonOr(fileOf(config.stateDir), null)?.limits || {};
  if (open.some(([kind, limit]) => endOf(kind, limit).at <= now || isAhead(stored[kind], now))) change(config, now, () => {});
};

// For monitor_status: { now: [...], last, unrecognised }, or null when there is nothing to say. `now` may be read before anybody closed one
// whose time has passed.
const planLimitFacts = (record, now = Date.now()) => {
  const limits = limitsIn(record, now).map(([kind, limit]) => ({ kind, wholePlan: WHOLE_PLAN.includes(kind), reachedAt: limit.reachedAt, resetsAt: limit.resetsAt, ...(isOpen(limit) && endOf(kind, limit).at > now ? {} : { overAt: limit.overAt || iso(endOf(kind, limit).at), overBy: limit.overBy || endOf(kind, limit).by }) }));
  const [last] = limits.filter((limit) => limit.overAt).sort((a, b) => b.overAt.localeCompare(a.overAt));
  const shapes = shapesIn(record, now).map(({ shape, count, lastAt }) => ({ shape, count, lastAt }));
  if (!limits.length && !shapes.length) return null;
  return { now: limits.filter((limit) => !limit.overAt), ...(last ? { last } : {}), ...(shapes.length ? { unrecognised: shapes } : {}) };
};

module.exports = { FILE, resetOf, shapeOf, noteFailure, noteTurnEnd, noteResumed, closeDue, planLimitFacts };
