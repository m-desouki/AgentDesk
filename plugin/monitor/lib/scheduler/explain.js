// One-line reasons for the page, the deferral reasons and the headline, in the project's language. The words live in the
// dictionary (i18n.js, keys sched.*): Arabic is Modern Standard, official terms (Gate, MAIN, Merge, TASK-n, model names)
// stay as they are, digits are Western.
const i18n = require('../i18n-safe');

const MODEL_NAME = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };
const num = (n) => String(Math.round(Number(n) * 10) / 10);
const modelName = (m) => MODEL_NAME[m] || m || '';

const createExplainer = (language = 'en') => {
  const priorityName = (p) => (p === 'high' ? i18n.translate(language, 'sched.priority.high') : p === 'low' ? i18n.translate(language, 'sched.priority.low') : i18n.translate(language, 'sched.priority.medium'));
  const stageName = (s) => {
    switch (s) {
      case 'build': return i18n.translate(language, 'sched.stage.build');
      case 'review': return i18n.translate(language, 'sched.stage.review');
      case 'merge': return i18n.translate(language, 'sched.stage.merge');
      case 'main': return i18n.translate(language, 'sched.stage.main');
      case 'deploy': return i18n.translate(language, 'sched.stage.deploy');
      default: return i18n.translate(language, 'sched.stage.gate');
    }
  };
  // Minutes up to two hours, then hours up to two days, then days: 2544 minutes read as 42 hours, not as raw minutes.
  const waited = (min) => {
    if (!(min >= 1)) return '';
    if (min < 120) return i18n.translate(language, 'sched.part.waited', { n: Math.round(min) });
    if (min < 48 * 60) return i18n.translate(language, 'sched.part.waitedH', { n: Math.round(min / 60) });
    return i18n.plural(language, 'sched.part.waitedD', Math.round(min / 1440));
  };

  const reasonFor = (s) => {
    const p = s.reasoning.factors;
    const extra = `${waited(p.ageMin)}${p.ownerWait ? i18n.translate(language, 'sched.part.ownerWait') : ''}${p.dependents ? i18n.translate(language, 'sched.part.dependents', { n: p.dependents }) : ''}`;
    const model = modelName(s.model);
    switch (s.action) {
      case 'start-build': return i18n.translate(language, 'sched.reason.build', { model, priority: priorityName(p.priority), extra });
      case 'start-mockup': return i18n.translate(language, 'sched.reason.mockup', { model });
      case 'start-fix': return i18n.translate(language, 'sched.reason.fix', { model, stage: stageName(s.failedStage), extra });
      case 'start-review': return s.rereview ? i18n.translate(language, 'sched.reason.rereview', { model, extra }) : i18n.translate(language, 'sched.reason.review', { model, extra });
      case 'task-gate': return i18n.translate(language, 'sched.reason.taskGate', { extra });
      case 'merge': return i18n.translate(language, 'sched.reason.merge', { n: s.batch.length });
      case 'main-gate': return i18n.translate(language, 'sched.reason.mainGate', { n: s.covers.length });
      case 'deploy': return i18n.translate(language, 'sched.reason.deploy', { extra: s.commit ? i18n.translate(language, 'sched.part.onCommit', { commit: s.commit }) : '' });
      default: return '';
    }
  };

  const deferralText = (code, d = {}) => {
    switch (code) {
      case 'hard': return i18n.translate(language, 'sched.defer.hard', { load: num(d.load), limit: num(d.limit) });
      case 'load': return i18n.translate(language, 'sched.defer.load', { after: num(d.after), limit: num(d.limit) });
      case 'gates': return i18n.translate(language, 'sched.defer.gates', { used: d.used, limit: d.limit });
      case 'files': return i18n.translate(language, 'sched.defer.files', { with: d.with, extra: d.area ? i18n.translate(language, 'sched.part.area', { area: d.area }) : '' });
      case 'main': return i18n.translate(language, 'sched.defer.main');
      case 'held': return i18n.translate(language, 'sched.defer.held');
      case 'heavy': return i18n.translate(language, 'sched.defer.heavy', { limit: d.limit });
      case 'budget': return i18n.translate(language, 'sched.defer.budget', { model: modelName(d.model) });
      case 'batch': return i18n.translate(language, 'sched.defer.batch', { limit: d.limit });
      case 'deps': return i18n.translate(language, 'sched.defer.deps', { list: (d.waitingFor || []).join(i18n.translate(language, 'list.sep')) });
      case 'owner': return i18n.translate(language, 'sched.defer.owner');
      case 'deferred': return i18n.translate(language, 'sched.defer.deferred');
      case 'outranked': return i18n.translate(language, 'sched.defer.outranked');
      case 'noGatePassed': return i18n.translate(language, 'sched.defer.noGatePassed');
      default: return code;
    }
  };

  const headlineFor = (status, count) => {
    if (status === 'ok') return count === 1 ? i18n.translate(language, 'sched.head.one') : count === 2 ? i18n.translate(language, 'sched.head.two') : i18n.translate(language, 'sched.head.many', { n: count });
    if (status === 'load-high') return i18n.translate(language, 'sched.head.loadHigh');
    if (status === 'blocked') return i18n.translate(language, 'sched.head.blocked');
    if (status === 'off') return i18n.translate(language, 'sched.head.off');
    return i18n.translate(language, 'sched.head.idle');
  };

  const formula = () => i18n.translate(language, 'sched.formula');

  return { reasonFor, deferralText, headlineFor, formula };
};

module.exports = { createExplainer, modelName, MODEL_NAME };
