'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

function create(onStatus, spawnWorker = spawn) {
  let child = null;
  function start(goals, budget) {
    if (child || !goals.length) return false;
    const worker = spawnWorker(process.env.MOBINGI_PYTHON || 'python', ['-u', '-B', path.join(__dirname, 'scenario_runner.py')], {
      cwd: path.resolve(__dirname, '../..'), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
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
      onStatus(result ?? { state: 'ended', spent: null, text: error || '시나리오 실행기가 종료되었습니다.' });
    });
    worker.stdin.write(`${JSON.stringify({ goals, budget })}\n`);
    return true;
  }
  const write = (command) => { if (child?.stdin.writable) child.stdin.write(`${command}\n`); };
  return { start, busy: () => !!child, stop: (force = false) => write(force ? 'force' : 'finish'), resume: () => write('resume') };
}

module.exports = { create };
