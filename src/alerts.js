// alerts.js - when a webhook alert goes out (user 2026-12-01), from the runner's status lines:
// - 완료 (goals reached): once.
// - 중단 that needs a person: once when it happens, then every 10 minutes until it is cleared -
//   a pause (in-game popup, 연속 실행 확인, 타닌 가루 분해 요청) clears when the run goes on or ends;
//   an ended run (character changed, an error, nothing left to do) clears when the user starts a run again or opens the
//   widget menu (confirm()) or the app quits.
// - the wing limit / balance reached: 중단, once, no repeat.
// - a refusal the runner keeps trying again (loading, a collect not ready, …): 확인 필요 at once, then every 10 minutes
//   until a try goes through or the run ends (user 12-01); confirm() does not end it. A heavy bag's pause the same.
// - the user's own stop: nothing. A loading screen: as a retry that clears by itself. A dialogue pause clears by itself, so it is only sent if it is still
//   there after GRACE.
// A one-time alert that no hook took is tried once more after RETRY; a repeating one just waits for its next turn.
'use strict';

const EVERY = 10 * 60 * 1000;
const GRACE = 60 * 1000;
const RETRY = 60 * 1000;

// deliver(event) -> Promise<true | false | null>  (null: no hook is on - nothing to retry)
function create({ deliver, now = Date.now, every = EVERY, grace = GRACE, retry = RETRY }) {
  let pending = null;           // { event, at, since, repeat, sent, retried }
  let context = { scenario: '', percent: null };

  function schedule(event, { delay = 0, repeat = false } = {}) {
    const t = now();
    pending = { event: { ...context, ...event }, at: t + delay, since: t, repeat, sent: 0, retried: false };
    tick();
  }

  function tick() {
    const job = pending;
    if (!job || now() < job.at) return;
    const minutes = Math.round((now() - job.since) / 60000);      // 0 for one sent at once; a delayed first says how long
    job.sent += 1;
    job.at = job.repeat ? now() + every : Infinity;
    Promise.resolve(deliver({ ...job.event, minutes })).then((ok) => {
      if (ok === false && !job.repeat && !job.retried && pending === job) {
        job.retried = true;
        job.sent -= 1;
        job.at = now() + retry;
      }
    }, () => {});
  }

  return {
    // a run starts: scenario = its name
    start(scenario) { pending = null; context = { scenario, percent: null }; },
    status(info) {
      if (info.state === 'progress') { context.percent = info.percent; return; }
      if (info.state === 'running') {
        // a retry's pause ends only when the runner says it went through (resumed), not at each try's own line
        if (pending?.event.kind === 'pause' && (!pending.event.hold || info.resumed)) pending = null;
        return;
      }
      if (info.state === 'manual') { schedule({ kind: 'pause', text: info.text }, { repeat: true }); return; }
      if (info.state === 'blocked') {
        if (info.kind === 'retry' || info.kind === 'weight' || info.kind === 'loading') {
          // a refusal the runner tries again / a heavy bag / a loading screen (user 12-01, 12-02): 확인 필요, then every
          // 10 minutes (its own clock, not the retries') until the run goes on (resumed) or ends. One that clears by
          // itself (quiet) sends its first only once it is still there after 10 minutes; one that needs a person, at
          // once - and it takes over a quiet one's slower clock. A new text (the bag's percent) is kept for the next.
          const hold = info.kind === 'loading' ? 'retry' : info.kind;
          const quiet = !!info.quiet || info.kind === 'loading';
          if (pending?.event.hold === hold && (quiet || !pending.event.quiet)) { pending.event.text = info.text; return; }
          schedule({ kind: 'pause', text: info.text, resume: false, hold, retry: hold === 'retry', ...(quiet && { quiet: true }) },
            { repeat: true, delay: quiet ? every : 0 });
          return;
        }
        schedule({ kind: 'pause', text: info.text, resume: !!info.manual }, { repeat: true, delay: info.manual ? 0 : grace });
        return;
      }
      if (info.state !== 'ended') return;
      pending = null;
      const spent = Number.isInteger(info.spent) ? info.spent : null;
      if (info.outcome === 'done') schedule({ kind: 'done', text: info.text, spent });
      else if (info.outcome === 'limit') schedule({ kind: 'halt', text: info.text, spent });
      else if (info.outcome !== 'stopped') schedule({ kind: 'halt', text: info.text, spent }, { repeat: true });
    },
    // the user has seen it (menu opened / a new run): an ended run's repeats stop; a pause keeps going until it clears
    confirm() { if (pending && pending.event.kind !== 'pause') pending = null; },
    tick,
    pending: () => pending && { ...pending.event, at: pending.at, repeat: pending.repeat },
  };
}

module.exports = { create, EVERY, GRACE, RETRY };
