// A step run again and again, each run DELAY ms after the last one ended. A run that throws (or rejects) is told to onError, and the
// next run is still set: one bad tick never ends the repeat for good. The timer does not keep the process alive. No dependencies.
const repeatTick = (step, delayMs, { onError = () => {}, setTimer = setTimeout } = {}) => {
  const next = () => {
    const timer = setTimer(async () => {
      try { await step(); } catch (e) { try { onError(e); } catch { /* the report is no reason to stop */ } } finally { next(); }
    }, delayMs);
    timer?.unref?.();
  };
  next();
};

module.exports = { repeatTick };
