// The project's name, for a line that Claude or a terminal reads: one plain phrase, whatever the config file says. \p{Cf}: the marks that
// are not seen but change what is, such as those that turn the direction of the text. No dependencies.
const plainName = (name) => String(name).replace(/[\u0000-\u001f\u007f"'`\\<>\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

module.exports = { plainName };
