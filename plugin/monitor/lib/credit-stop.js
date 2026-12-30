// Work on Console credit that stopped by itself, in words for the coordinator: monitor_status (scheduler/service.js) and the reminder at the next
// prompt (hooks/session-guard.js) say the same. The owner's own stop, and work that is off, are no news.
//
// INTERFACE
//   stopOf(record, { isAgreed })   '' | a reason of credit-spend.js | 'limit' (what is left covers no task) | 'restart' (the yes is gone: the monitor
//                                  started again, or the key changed). record: from readCredit(). isAgreed: the server knows whether the yes
//                                  holds; a hook does not, and leaves it out
//   stopText(reason)               the line
//   stopKey(record, reason)        the same as long as it is the same stop
const i18n = require('./i18n-safe');
const { LEAST_USD } = require('./credit-models');

const stopOf = (record, { isAgreed = true } = {}) => {
  if (record.problem || !record.enabled || record.stopped === 'owner') return '';
  if (record.stopped) return record.stopped;
  if (!record.capUsd) return ''; // "nothing starts" is the owner's own choice in the panel
  if (record.leftUsd + record.reservedUsd < LEAST_USD) return 'limit'; // what the runs at work have set aside may come back
  return isAgreed ? '' : 'restart';
};
const YES = 'Nothing starts there until the owner turns it on again in the credit panel of the monitor and says yes in the window that opens';
const WORDS = {
  limit: 'what is left of the spending limit covers no more task. Nothing starts there until the owner raises the limit in the credit panel of the monitor',
  restart: `the monitor was stopped or ended, the computer restarted, or the key changed, and the yes ended with that. ${YES}`,
};
const stopText = (reason) => `work on the owner's Console credit stopped by itself: ${WORDS[reason] || `${i18n.translate('en', 'credit.stops')[reason] || reason}. ${YES}`}. Only the owner can do that: tell them once, with the reason. Until then its tasks are yours to start`;
const stopKey = (record, reason) => `${reason} ${reason === 'limit' ? record.capUsd : record.runs.at(-1)?.id || ''}`;

module.exports = { stopOf, stopText, stopKey };
