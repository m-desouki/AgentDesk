// The project's name, for a line that Claude or a terminal reads: one plain phrase, whatever the config file says. No dependencies.
const plainName = (name) => String(name).replace(/[\u0000-\u001f\u007f"'`\\<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

module.exports = { plainName };
