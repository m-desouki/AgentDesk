// What the owner loses with a choice, said on the card: a line of its own above the summary and in the effect of the recommended option.
const i18n = require('./i18n-safe');

// The option a recommendation names, as the page picks it (recommendedOption, index.html): exactly one, or none.
const recommendedLabel = (labels, recommendation) => {
  const names = (label) => { const whole = label.trim(); const bare = whole.replace(/^[^\s:：]{1,3}[:：]\s*/, ''); return bare.length >= 4 && bare !== whole ? [whole, bare] : [whole]; };
  const named = labels.filter((label) => label.trim() && names(label).some((name) => recommendation.includes(name)));
  return named.length === 1 ? named[0] : '';
};

// explanation: { summary, options, recommendation }. A text that already starts with the line (copied from the card) keeps one.
const withRemoves = (explanation, removes, language) => {
  if (!removes?.length) return explanation;
  const line = i18n.translate(language, 'card.removes', { list: removes.join(i18n.translate(language, 'list.sep')) });
  const under = (text) => (text.startsWith(line) ? text : [line, text].filter(Boolean).join('\n\n'));
  const label = recommendedLabel(explanation.options.map((option) => option.label), explanation.recommendation);
  return {
    ...explanation,
    summary: under(explanation.summary),
    options: explanation.options.map((option) => (label && option.label === label ? { ...option, effect: under(option.effect) } : option)),
    removes,
  };
};

module.exports = { withRemoves };
