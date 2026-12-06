// connector.js - the game's AI connector (MabinogiMobile_CLI.exe), straight from Node (no Python, nothing of the
// workspace - user 2026-12-01). The first runner went through the workspace's tools/mmlib.py; this keeps its contract:
// - ALLOWED: the free reads the runner uses, the free actions (stop_action, complete_altering_work) and the three
//   paid execute_* (정령의 날개 5 each). Anything else is refused here, before a process starts. Whether a paid call
//   may go (the budget, the balance, the same character) is the runner's to check, before it calls.
// - call(command, body, { allowError }) -> the parsed body. MMError when the CLI could not deliver it (exit != 0 -
//   exit 3 = canceled, the message carries "-> exit 3 ("), GameError when the game refused and allowError is off.
// - The exe: ../shared/findcli.js (MOBINGI_CLI, the registry's install folder, a running game's folder, Program Files (x86) on
//   C: - F:, PATH - the same file in 숙제도우미 and 무게추), asked at each call (kept once found); a missing one says
//   where it looked (the log's detail).
// - A body: an object as compact JSON; ASCII as it is, anything else as base64:<utf-8> - Windows eats Korean in argv.
// - Actions block until the game ends them (the game itself answers by 9 minutes); reads get a timeout.
// - fresh: a read that must not come from a cache - the character check and the wing balance around paid calls. Inside
//   the mobingi-addon host the add-on's execFile is the host's game broker, which answers reads from a cache of at
//   least 5 s (docs/game-broker-design.md) and reads anew for mobingiFresh: true. Node ignores the option, so the app
//   installed on its own runs the same either way.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const cli = require('../shared/findcli');

const READS = ['get_my_info', 'get_currencies', 'get_items', 'get_inventory', 'get_activity', 'get_altering_works',
  'get_alterable_items', 'get_gatherable_items', 'get_craftable_items', 'get_current_environment'];
const FREE_ACTIONS = ['stop_action', 'complete_altering_work'];
const PAID = new Set(['execute_gathering', 'execute_altering', 'execute_crafting']);
const ALLOWED = new Set([...READS, ...FREE_ACTIONS, ...PAID]);
const WING = '정령의 날개';
const COST = 5;
const EXIT_MEANING = { 2: 'usage_error', 3: 'canceled', 4: 'unknown_command', 5: 'disconnected' };
const LAST_PATH = () => path.join(process.env.LOCALAPPDATA || '', 'MabinogiMobileCLI', 'last-response.json');
const READ_TIMEOUT = 60 * 1000;
const ACTION_TIMEOUT = 15 * 60 * 1000;      // a safety net only: the game answers an action by 9 minutes

class MMError extends Error {}
class GameError extends Error {
  constructor(code, message, data) { super(`${code}${message ? ` · ${message}` : ''}`); this.code = code; this.data = data; }
}

function encodeBody(body) {
  if (body == null || body === '') return null;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  if (text.startsWith('base64:')) return text;
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7f]*$/.test(text) ? text : `base64:${Buffer.from(text, 'utf8').toString('base64')}`;
}

// The response's payload list, or null if it has no single obvious one ({"items": []} is an empty result; a response
// with no list at all is not a list response)
function payloadList(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const lists = Object.values(data).filter(Array.isArray);
    if (lists.length === 1) return lists[0];
  }
  return null;
}

// create({ exe?, execFileImpl?, lastPath?, locate?, searched? }) -> { call, who, payloadList, WING, MMError, GameError }
function create(o = {}) {
  const execFileImpl = o.execFileImpl ?? execFile;
  const lastPath = o.lastPath ?? LAST_PATH();
  const locate = o.locate ?? cli.locate;
  const searched = o.searched ?? cli.searched;

  async function invoke(command, body, fresh) {
    const exe = o.exe ?? await locate();
    const encoded = encodeBody(body);
    const argv = encoded === null ? [command] : [command, encoded];
    const timeout = READS.includes(command) ? READ_TIMEOUT : ACTION_TIMEOUT;
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const options = { windowsHide: true, timeout, encoding: 'buffer', maxBuffer: 64 << 20 };
      if (fresh) options.mobingiFresh = true;
      execFileImpl(exe, argv, options, (err, stdout) => {
        if (err && err.code === 'ENOENT') { reject(Object.assign(new MMError('MabinogiMobile_CLI.exe를 찾지 못했습니다.'), { searched: searched() })); return; }
        if (err && err.killed) { reject(new MMError(`${command} -> 응답 시간 초과`)); return; }
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout: Buffer.from(stdout || '').toString('utf8').trim(), started });
      });
    });
  }

  function parse(stdout, started) {
    if (stdout) { try { return JSON.parse(stdout); } catch { /* the file below */ } }
    try {
      if (fs.statSync(lastPath).mtimeMs < started - 1000) return null;     // an old answer is no answer
      return JSON.parse(fs.readFileSync(lastPath, 'utf8'));
    } catch { return null; }
  }

  async function call(command, body = null, { allowError = false, fresh = false } = {}) {
    if (!ALLOWED.has(command)) throw new MMError(`보내지 않는 명령: ${command}`);
    const { code, stdout, started } = await invoke(command, body, fresh);
    if (code !== 0) throw new MMError(`${command} -> exit ${code} (${EXIT_MEANING[code] || 'unknown'})`);
    const data = parse(stdout, started);
    if (data === null || data === undefined) throw new MMError(`${command} -> 읽을 수 없는 응답`);
    if (!allowError && data && typeof data === 'object' && !Array.isArray(data) && data.error) throw new GameError(data.error, data.message || '', data);
    return data;
  }

  // the character, as far as the connector tells: [bag max weight, combat class] - null while loading. fresh: not from
  // the host broker's cache (the checks around paid calls)
  async function who({ fresh = false } = {}) {
    const v = await call('get_my_info', null, { fresh });
    const weight = (v && v.Vitals || {}).InventoryWeightMax;
    let job = v && v.EnabledCombatJobDisplayName;
    if (job && typeof job === 'object') job = job.Value;
    if (!job || typeof weight !== 'number' || !(weight >= 100 && weight <= 100000)) return null;
    return `${Math.round(weight)}|${job}`;
  }

  return { call, who, payloadList, WING, MMError, GameError };
}

module.exports = { create, encodeBody, payloadList, ALLOWED, PAID, READS, WING, COST, MMError, GameError };
