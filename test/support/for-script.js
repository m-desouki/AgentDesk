// A value as a literal inside code that a test builds for the page to evaluate. JSON alone leaves `<`, `>` and the two line separators of
// Unicode as they are, and code that holds them can end a script element or a line.
const forScript = (value) => JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

module.exports = { forScript };
