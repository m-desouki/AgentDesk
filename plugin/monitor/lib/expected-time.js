// The time somebody gives a run in its description: "TASK-9 [~60m] merge the branches". Whole minutes, 1 to 360. Pure, no dependencies.
// A tag it can read is taken out of the text; a malformed one ("[~0m]", "[~2h]") is ignored and stays in it.
// Read by hooks/record-agent.js (the description of a launch) and lib/credit-service.js (the description of the task).
const EXPECTED_TAG = /(?<!\s)\s*\[~(\d+)\s*m\]/i;
const MAX_EXPECTED_MIN = 360;
const isExpectedMs = (ms) => Number.isInteger(ms) && ms >= 60000 && ms <= MAX_EXPECTED_MIN * 60000 && ms % 60000 === 0;
const expectedTagOf = (description) => {
  const text = String(description || '');
  const found = text.match(EXPECTED_TAG);
  const minutes = found ? Number(found[1]) : 0;
  if (!(Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_EXPECTED_MIN)) return { description: text, expectedMs: 0 };
  return { description: text.replace(EXPECTED_TAG, ' ').replace(/\s+/g, ' ').trim(), expectedMs: minutes * 60000 };
};

module.exports = { expectedTagOf, isExpectedMs };
