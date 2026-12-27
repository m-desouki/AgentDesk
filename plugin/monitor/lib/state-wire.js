// What /api/state puts on the wire. The server keeps the full state for its own use; the page gets it smaller:
//  - a finished task's gate record is cut to the two fields the lists read (result, commit); the drawer fetches the rest from
//    /api/item/<id>, so nothing the page draws changes;
//  - the JSON is gzip-compressed once per distinct body, for clients that accept it.
const zlib = require('zlib');

const LIST_CHECK_FIELDS = ['result', 'commit', 'phase'];
const MIN_GZIP_BYTES = 1024;

const slimCheck = (check) => {
  if (!check || typeof check !== 'object') return check;
  const out = {};
  for (const key of LIST_CHECK_FIELDS) if (check[key] !== undefined) out[key] = check[key];
  return out;
};

// A shallow copy of the state with finished tasks' checks cut down. Open tasks keep their whole check (the pipeline rows read it).
const wireState = (state) => {
  if (!state || !Array.isArray(state.tasks)) return state;
  return { ...state, tasks: state.tasks.map((t) => (t && t.status === 'Done' && t.check ? { ...t, check: slimCheck(t.check) } : t)) };
};

const acceptsGzip = (header) => /\bgzip\b/i.test(String(header || ''));

// One compressed copy of the latest body; a new body replaces it. Compression happens on the first request that wants it.
const createGzipCache = () => {
  let json = null;
  let packed = null;
  return (body) => {
    if (body.length < MIN_GZIP_BYTES) return null;
    if (body !== json) { packed = zlib.gzipSync(body, { level: 6 }); json = body; }
    return packed;
  };
};

module.exports = { wireState, slimCheck, acceptsGzip, createGzipCache };
