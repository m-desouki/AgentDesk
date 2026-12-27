// List prices of the Claude API, for the cost estimate in the usage panel, the CLI's `usage` and the monitor_usage tool.
//
// This is the one table to edit when prices change. Every number is US dollars per million tokens, copied from Anthropic's
// pricing page (the "Model pricing" table) on the date below. Nothing is downloaded; update the table and the date by hand.
//   source: https://platform.claude.com/docs/en/about-claude/pricing
//
// What the estimate is: tokens × list price. It is NOT a bill. A Pro or Max subscription is not charged per token, and an API
// account can have discounts, batch pricing, fast mode, data-residency multipliers or a cloud provider's own prices.
// Two simplifications, because the monitor stores one number per kind of token:
//   - cache writes are priced at the 5-minute rate (a 1-hour write costs more);
//   - Claude Haiku 5.5 is priced at its rate for prompts up to 100,000 tokens (longer prompts cost more).
// A model that is not in the table gets no cost at all (the page shows "—"), never a guess.
//
// A project can replace or add prices: "pricing" in .claude/monitor.json (dollars per million tokens, same four fields), or
// "usage.pricesFile" (a LiteLLM-format file, dollars per token). "pricing": false turns the estimate off. No dependencies.
const PRICES_CHECKED_ON = '2026-12-22';
const PRICES_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing';

//                              input   cache write (5m)   cache read   output
const LIST_PRICES_PER_MTOK = {
  'claude-fable-5-2':  { input: 8,    cacheWrite: 10,    cacheRead: 0.20, output: 40 },
  'claude-mythos-5-2': { input: 8,    cacheWrite: 10,    cacheRead: 0.20, output: 40 },
  'claude-fable-5-1':  { input: 10,   cacheWrite: 12.50, cacheRead: 0.25, output: 50 },
  'claude-mythos-5-1': { input: 10,   cacheWrite: 12.50, cacheRead: 0.25, output: 50 },
  'claude-fable-5':    { input: 10,   cacheWrite: 12.50, cacheRead: 1,    output: 50 },
  'claude-mythos-5':   { input: 10,   cacheWrite: 12.50, cacheRead: 1,    output: 50 },
  'claude-opus-5-6':   { input: 4,    cacheWrite: 5,     cacheRead: 0.20, output: 20 },
  'claude-opus-5-5':   { input: 4,    cacheWrite: 5,     cacheRead: 0.20, output: 20 },
  'claude-opus-5':     { input: 5,    cacheWrite: 6.25,  cacheRead: 0.50, output: 25 },
  'claude-opus-4-8':   { input: 5,    cacheWrite: 6.25,  cacheRead: 0.50, output: 25 },
  'claude-opus-4-7':   { input: 5,    cacheWrite: 6.25,  cacheRead: 0.50, output: 25 },
  'claude-opus-4-6':   { input: 5,    cacheWrite: 6.25,  cacheRead: 0.50, output: 25 },
  'claude-opus-4-5':   { input: 5,    cacheWrite: 6.25,  cacheRead: 0.50, output: 25 },
  'claude-opus-4-1':   { input: 15,   cacheWrite: 18.75, cacheRead: 1.50, output: 75 },
  'claude-opus-4':     { input: 15,   cacheWrite: 18.75, cacheRead: 1.50, output: 75 },
  'claude-sonnet-5-6': { input: 2,    cacheWrite: 2.50,  cacheRead: 0.10, output: 10 },
  'claude-sonnet-5-5': { input: 2,    cacheWrite: 2.50,  cacheRead: 0.10, output: 10 },
  'claude-sonnet-5':   { input: 2,    cacheWrite: 2.50,  cacheRead: 0.20, output: 10 },
  'claude-sonnet-4-6': { input: 3,    cacheWrite: 3.75,  cacheRead: 0.30, output: 15 },
  'claude-sonnet-4-5': { input: 3,    cacheWrite: 3.75,  cacheRead: 0.30, output: 15 },
  'claude-sonnet-4':   { input: 3,    cacheWrite: 3.75,  cacheRead: 0.30, output: 15 },
  'claude-haiku-5-5':  { input: 0.10, cacheWrite: 0.125, cacheRead: 0.01, output: 0.50 },
  'claude-haiku-4-5':  { input: 1,    cacheWrite: 1.25,  cacheRead: 0.10, output: 5 },
};

const PRICE_KEYS = ['input', 'output', 'cacheWrite', 'cacheRead'];
const PER_MTOK = 1e6;

// The id of an answer can carry a context-window tag or a snapshot date: claude-sonnet-5-5[1m], claude-haiku-5-5-20261001.
const baseModelId = (model) => String(model || '').replace(/^anthropic\//, '').replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');

const isPrice = (entry) => Boolean(entry) && typeof entry === 'object' && PRICE_KEYS.every((key) => Number.isFinite(entry[key]) && entry[key] >= 0);
const perToken = (entry) => Object.fromEntries(PRICE_KEYS.map((key) => [key, entry[key] / PER_MTOK]));

// The prices to use for one project, as dollars per token keyed by model id, or null when the estimate is turned off.
//   pricing      the project's "pricing" (already checked by lib/config.js): false, or { model: { input, output, cacheWrite, cacheRead } } per million tokens
//   filePrices   what readPrices() got from "usage.pricesFile" (dollars per token), or null
// Later sources win: the built-in table, then the file, then "pricing". "pricing" for a base id also covers the dated and
// tagged ids of that model, so the file's entries for those are left out.
const SOURCES = new WeakMap(); // price → 'list', 'file' or 'project'
const sourceOf = (price) => SOURCES.get(price);
const resolvePrices = ({ pricing = {}, filePrices = null } = {}) => {
  if (pricing === false) return null;
  const prices = {};
  const use = (model, price, source) => { SOURCES.set(price, source); prices[model] = price; };
  const own = Object.fromEntries(Object.entries(pricing || {}).filter(([, entry]) => isPrice(entry)));
  for (const [model, entry] of Object.entries(LIST_PRICES_PER_MTOK)) use(model, perToken(entry), 'list');
  for (const [model, entry] of Object.entries(filePrices || {})) if (!own[baseModelId(model)]) use(model, entry, 'file');
  for (const [model, entry] of Object.entries(own)) use(model, perToken(entry), 'project');
  return prices;
};

// The price of one model: its exact id first (a project may price a dated snapshot on its own), then its base id.
const priceFor = (prices, model) => (prices ? prices[model] || prices[baseModelId(model)] || null : null);

module.exports = { PRICES_CHECKED_ON, PRICES_SOURCE, LIST_PRICES_PER_MTOK, PRICE_KEYS, baseModelId, isPrice, resolvePrices, priceFor, sourceOf };
