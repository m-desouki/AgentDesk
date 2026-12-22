// A date Backlog.md wrote, as milliseconds (NaN when it is none). Older versions write "2026-11-20 10:00", in UTC and without saying
// so; the newer ones write a full ISO time. No dependencies.
const timeOf = (value) => { const text = String(value || '').trim(); return Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(text) ? `${text.replace(' ', 'T')}Z` : text); };

module.exports = { timeOf };
