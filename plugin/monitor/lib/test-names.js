// Readable names for the project's test files, for the monitor's test panel (the file name stays in a tooltip). No dependencies.
//   test-names.json   the project's own map (gate.testNames in .claude/monitor.json): one short description per test file,
//                     in whatever language the project writes them. test/test-names.test.js checks a project's map when
//                     TEST_DIR is set.
//   describeTest()    the description, or - for a file that is not in the map - one generated from the words of the
//                     file name, in the project's language (config `language`)
const path = require('path');
const i18n = require('./i18n-safe');
const { readPlainFile } = require('./project-file');

const projectConfig = require('./config').loadConfigIfPresent();
const LANGUAGE = i18n.normalize(projectConfig?.language);

// The map belongs to the project (gate.testNames in .claude/monitor.json). A project without one gets generated names only.
const readNames = () => {
  const { testNamesFile } = projectConfig?.gate || {};
  if (!testNamesFile) return {};
  try {
    const names = JSON.parse(readPlainFile(testNamesFile));
    if (names && typeof names === 'object' && !Array.isArray(names)) return names;
    throw new Error('it is not a map of file names to descriptions');
  }
  catch (e) { console.error(`test-names: could not read ${testNamesFile} (${e.message}); using generated names`); return {}; }
};
const NAMES = readNames();

const baseOf = (file) => path.basename(String(file || '')).replace(/\.test\.[cm]?js$/i, '');

// Arabic: two or more words read as one phrase when the first drops its article ("the table the prices" → "table of the prices").
const joinArabic = (words) => (words.length > 1 ? [words[0].replace(i18n.match.arabicArticle, ''), ...words.slice(1)] : words).join(' ');
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// The first word of a file name is its area, the rest say what is tested: "<what> in <area>", then TASK ids, then (API) / (browser).
// Arabic takes the words from the dictionary's table (a general web-app vocabulary; unknown words are left out); English uses the
// words of the file name as they are.
const generate = (base, language = LANGUAGE) => {
  const text = (key, vars) => i18n.translate(language, `testName.${key}`, vars);
  const tasks = [];
  const rest = base.replace(/(^|-)task-?(\d+)(?=-|$)/gi, (_m, sep, n) => { tasks.push(`TASK-${n}`); return sep; });
  let tokens = rest.toLowerCase().split('-').filter(Boolean);
  const browser = tokens.includes('browser');
  const api = tokens.includes('api');
  tokens = tokens.filter((token) => token !== 'browser' && token !== 'api');
  const arabic = i18n.normalize(language) === 'ar';
  const words = arabic ? tokens.map((token) => i18n.testWords[token]).filter(Boolean) : tokens;
  const what = arabic ? joinArabic(words.slice(1).reverse()) : words.slice(1).join(' ');
  let label = !words.length ? (tasks.length ? text('generic') : text('none'))
    : words.length === 1 ? (arabic ? words[0] : capitalize(words[0]))
      : text('in', { what, area: arabic ? words[0] : capitalize(words[0]) });
  if (tasks.length) label += ` ${tasks.join(' ')}`;
  if (api) label += ' (API)';
  if (browser) label += ` ${text('browser')}`;
  return label;
};

// { file: 'x.test.js', label: 'the readable name', mapped: true when it came from test-names.json }
const describeTest = (file) => {
  const base = baseOf(file);
  const name = `${base}.test.js`;
  const label = Object.hasOwn(NAMES, name) && typeof NAMES[name] === 'string' ? NAMES[name] : '';
  return label ? { file: name, label, mapped: true } : { file: name, label: generate(base), mapped: false };
};

module.exports = { describeTest, generate, NAMES };
