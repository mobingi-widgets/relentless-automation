// worker.js - the scenario runner behind the same JSON-lines pipe the first (Python) runner had, but in this process:
// spawnWorker() hands scenario-process.js a child-process look-alike. stdin: the request line { goals, budget }, then
// "finish" | "stop" (finish the current work), "force" (ask the game to stop it now), "resume"; stdout: one JSON line
// per status, the last { state: 'ended', text, spent, attempts, outcome } (runner.js); then 'close'.
'use strict';

const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createInterface } = require('node:readline');
const connectorLib = require('./connector');
const { End, Flag, runScenario } = require('./runner');
const words = require('./words');
const RECIPES = require('./recipes.json');

function spawnWorker({ api = connectorLib.create(), poll } = {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const stop = new Flag();
  const resume = new Flag();
  let runner = null;
  let started = false;
  const publish = (state, text, data = {}) => child.stdout.write(`${JSON.stringify({ state, text, ...data })}\n`);

  createInterface({ input: child.stdin }).on('line', (raw) => {
    const line = raw.trim();
    if (!started) {
      started = true;
      let request;
      try { request = JSON.parse(line); } catch { request = null; }
      void main(request);
      return;
    }
    if (line === 'finish' || line === 'stop') stop.set();
    if (line === 'force') { stop.set(); if (runner) void runner.forceStop().catch(() => {}); }
    if (line === 'resume') resume.set();
  }).on('close', () => stop.set());

  async function main(request) {
    try {
      if (!request || !Array.isArray(request.goals)) throw new Error('시나리오 요청을 읽을 수 없습니다.');
      const emit = (state, text, data) => publish(state, text, data);
      const result = await runScenario({ api, request, recipes: RECIPES, stop, resume, emit, poll,
        onRunner: (r) => { runner = r; } });
      publish('ended', result.text, { spent: result.spent, attempts: result.attempts, outcome: result.outcome,
        ...(result.detail && { detail: result.detail }), ...(result.noexe && { noexe: true }) });
    } catch (error) {
      // before the run starts (the plan, the character): End is Korean already; the connector's errors are not
      const said = error instanceof End ? { text: error.message, detail: error.detail } : words.failure(error);
      publish('ended', said.text, { spent: null, outcome: 'problem', ...(said.detail && { detail: said.detail }), ...(said.noexe && { noexe: true }) });
    } finally {
      child.stdout.end();
      setImmediate(() => child.emit('close', 0));
    }
  }
  return child;
}

module.exports = { spawnWorker };
