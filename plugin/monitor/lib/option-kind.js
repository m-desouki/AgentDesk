// What choosing a decision option means, as the coordinator said it on the card (details.json "kind"): yes goes ahead, no refuses,
// later puts the choice off. An option without one (every older card) is read from its label (i18n.js match).
const OPTION_KINDS = ['yes', 'no', 'later'];

module.exports = { OPTION_KINDS };
