// The command on a step card, as its Copy button gives it: only characters the owner can see on the card. A control character, a
// zero-width one or a direction mark would paste something else into the terminal than what the card shows. No dependencies.
const LINE_BREAK = /\r\n?|\u2028|\u2029/g;
const WIDE_SPACE = /[\t\u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000]/g;
const INVISIBLE = /(?!\n)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

// Line breaks inside stay (a command can have several lines); one at the end would run the command on paste, so it goes.
const plainCommand = (text) => String(text ?? '').replace(LINE_BREAK, '\n').replace(WIDE_SPACE, ' ').replace(INVISIBLE, '').trim();

module.exports = { plainCommand };
