'use strict';

const { createInterface } = require('node:readline');
const runnerWorker = require('./runner/worker');

// the scenario runner (src/runner/ - in this process since 1.0.0, no Python) behind a child-process-like pipe:
// spawnWorker() -> { stdin, stdout, stderr, 'close' } (test/smoke.js hands in a stand-in)
function create(onStatus, spawnWorker = () => runnerWorker.spawnWorker()) {
  let child = null;
  function start(goals, budget) {
    if (child || !goals.length) return false;
    const worker = spawnWorker();
    child = worker;
    let result, error;
    createInterface({ input: worker.stdout }).on('line', (line) => {
      let status;
      try { status = JSON.parse(line); } catch { return; }
      if (status.state === 'ended') result = status;
      else onStatus(status);
    });
    worker.stderr.setEncoding('utf8').on('data', (chunk) => { error = ((error ?? '') + chunk).slice(-1200); });
    worker.on('error', (failure) => { error = failure.message; });
    worker.stdin.on('error', () => {});
    worker.on('close', () => {
      child = null;
      onStatus(result ?? { state: 'ended', spent: null, outcome: 'problem', text: error || '시나리오 실행기가 종료되었습니다.' });
    });
    worker.stdin.write(`${JSON.stringify({ goals, budget })}\n`);
    return true;
  }
  const write = (command) => { if (child?.stdin.writable) child.stdin.write(`${command}\n`); };
  return { start, busy: () => !!child, stop: (force = false) => write(force ? 'force' : 'finish'), resume: () => write('resume') };
}

module.exports = { create };
