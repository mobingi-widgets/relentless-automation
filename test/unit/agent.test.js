// The agent window (shared/agent.js + the CLI shared/mobingi-agent.cmd/.ps1, user 2026-12-02): always on, so the safety
// is code - 127.0.0.1 and a token, no browser (Origin / Host / header), paid starts only with a budget of at most a
// fifth of the wings now, --yes for what cannot be undone, secrets never in the
// log, the notice's consent first; and the host's broker (an add-on registers instead of opening a port, its update.*
// answered by the host). The real CLI is run (PowerShell) against a channel in a temporary folder - nothing in the real
// %APPDATA%. Same file in every program.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const t = require('../lib/check')();

const SHARED = path.join(__dirname, '..', '..', 'src', 'shared');
const agent = require(path.join(SHARED, 'agent.js'));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-test-'));
process.env.MOBINGI_AGENT_DIR = DIR;

const logs = [];
let consent = true;
let wings = 1000;
const done = [];
const ch = agent.create({
  app: 'test-app', name: '시험 앱', version: '9.9.9', dir: DIR,
  log: (level, src, msg, detail) => logs.push(`${level} ${src} ${msg} ${detail || ''}`),
  applog: { recent: (n) => [{ time: 't', level: 'info', src: 'x', msg: '한 줄' }].slice(0, n) },
  consent: () => consent, show: () => done.push('show'), hide: () => done.push('hide'),
  wings: async () => wings,
  commands: [
    { name: 'echo', kind: 'read', summary: '되돌려 줌', args: [{ name: 'word', required: true }, { name: 'n', type: 'number' }],
      handler: async (a) => ({ word: a.word, n: a.n === undefined ? null : a.n }) },
    { name: 'hook.add', kind: 'free', summary: '비밀', args: [{ name: 'name', required: true }, { name: 'url', required: true, secret: true }],
      handler: async (a) => { done.push(`url:${a.url}`); return { name: a.name, urlSet: true, urlTail: a.url.slice(-4) }; } },
    { name: 'wipe', kind: 'free', summary: '지움', requiresConfirm: true, args: [{ name: 'id', required: true }],
      preview: async (a) => `${a.id}을(를) 지웁니다`, handler: async (a) => { done.push(`wipe:${a.id}`); return { wiped: a.id }; } },
    { name: 'run', kind: 'paid', summary: '날개', budgetArg: 'budget', args: [{ name: 'budget', type: 'number' }],
      handler: async (a) => { done.push(`run:${a.budget}`); return { started: true, budget: a.budget }; } },
    { name: 'boom', kind: 'free', summary: '거절', handler: async () => { throw agent.fail('not_now', '지금 안 됨'); } },
  ],
});
ch.start();

const CLI = path.join(SHARED, 'mobingi-agent.cmd');
// (async: the channel answers from this same process - a spawnSync would wait on itself)
function cli(args, input) {
  return new Promise((resolve) => {
    const p = spawn('cmd.exe', ['/d', '/s', '/c', `""${CLI}" ${args.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ')}"`],
      { env: { ...process.env, MOBINGI_AGENT_DIR: DIR }, windowsVerbatimArguments: true, windowsHide: true });
    let out = ''; let err = '';
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { err += c; });
    const timer = setTimeout(() => p.kill(), 30000);
    p.on('close', (code) => {
      clearTimeout(timer);
      let j = null;
      try { j = JSON.parse(out.trim()); } catch { /* text */ }
      resolve({ code, out, err, j });
    });
    p.stdin.end(input || '');
  });
}
function raw(port, headers, body = '{"op":"apps"}', method = 'POST', url = '/v1') {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, body: s }));
    });
    req.on('error', (e) => resolve({ status: 0, body: String(e) }));
    req.end(body);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  try {
    for (let i = 0; i < 50 && !(ch.file() && fs.existsSync(ch.file())); i++) await wait(50);
    const ep = JSON.parse(fs.readFileSync(ch.file(), 'utf8'));
    t.check('the endpoint file: under the given folder, 127.0.0.1 port, a 64-hex token, this pid', ch.file().startsWith(DIR) && ep.port > 0 && /^[0-9a-f]{64}$/.test(ep.token) && ep.pid === process.pid && ep.contract === 1 && ep.install === 'installed');
    const H = { Authorization: `Bearer ${ep.token}`, 'X-Mobingi-Agent': '1' };

    // ---------- no way in without the token, nor from a browser
    t.check('no token: 401', (await raw(ep.port, { 'X-Mobingi-Agent': '1' })).status === 401);
    t.check('a wrong token: 401', (await raw(ep.port, { Authorization: `Bearer ${'0'.repeat(64)}`, 'X-Mobingi-Agent': '1' })).status === 401);
    t.check('an Origin header (a browser page): 403', (await raw(ep.port, { ...H, Origin: 'http://evil.example' })).status === 403);
    t.check('a Host that is not 127.0.0.1:<port> (DNS rebinding): 403', (await raw(ep.port, { ...H, Host: `localhost:${ep.port}` })).status === 403);
    t.check('no X-Mobingi-Agent header: 403', (await raw(ep.port, { Authorization: H.Authorization })).status === 403);
    t.check('GET: 404', (await raw(ep.port, H, '', 'GET')).status === 404);
    const ok = await raw(ep.port, H);
    t.check('with the token: 200, the app listed', ok.status === 200 && JSON.parse(ok.body).result.some((a) => a.app === 'test-app'), ok.body.slice(0, 120));
    t.check('refusals are in the app log', logs.some((l) => l.includes('창구 요청 거절') && l.includes('Origin')));

    // ---------- the CLI (the real PowerShell one)
    let r = await cli(['apps']);
    t.check('cli apps: exit 0, the app and its Korean name', r.code === 0 && r.out.includes('test-app') && r.out.includes('시험 앱'), `${r.code} ${r.out}${r.err}`);
    r = await cli(['commands', 'test-app']);
    t.check('cli commands: the common ones and its own', r.code === 0 && ['info', 'log', 'show', 'hide', 'echo', 'run'].every((n) => r.out.includes(n)), r.out);
    r = await cli(['doc', 'test-app', 'run']);
    t.check('cli doc of a paid command: says the budget rule', r.code === 0 && r.out.includes('--budget') && r.out.includes('20%'), r.out);
    r = await cli(['capabilities', 'test-app']);
    t.check('cli capabilities: JSON, no handler in it', r.code === 0 && r.j && r.j.result.commands.some((c) => c.name === 'echo') && !r.out.includes('handler'), r.out.slice(0, 200));
    r = await cli(['test-app', 'echo', '한글 낱말', '--n', '3', '--json']);
    t.check('cli call with a Korean argument: comes back the same', r.code === 0 && r.j && r.j.result.word === '한글 낱말' && r.j.result.n === 3, r.out);
    r = await cli(['시험 앱', 'echo', 'x']);
    t.check('an app by its Korean name', r.code === 0 && r.out.includes('word: x'), r.out + r.err);
    r = await cli(['test-app', 'echo', '--json']);
    t.check('a missing argument: exit 2 bad_args', r.code === 2 && r.j && r.j.error === 'bad_args', r.out);
    r = await cli(['test-app', 'echo', 'x', '--zz', '1', '--json']);
    t.check('an unknown argument: exit 2 bad_args', r.code === 2 && r.j && r.j.error === 'bad_args', r.out);
    r = await cli(['test-app', 'nope', '--json']);
    t.check('an unknown command: exit 4', r.code === 4 && r.j && r.j.error === 'unknown_command', r.out);
    r = await cli(['no-such-app', 'info', '--json']);
    t.check('an unknown app: exit 4', r.code === 4 && r.j && r.j.error === 'unknown_app', r.out);
    r = await cli(['test-app', 'boom', '--json']);
    t.check('a refusal from the app: its code, exit 2', r.code === 2 && r.j && r.j.error === 'not_now', r.out);
    r = await cli(['test-app', 'show']);
    t.check('show: the app\'s own callback', r.code === 0 && done.includes('show'));

    // ---------- --yes
    r = await cli(['test-app', 'wipe', 'a1', '--json']);
    t.check('requiresConfirm without --yes: exit 2 needs_yes, what it would do, nothing done', r.code === 2 && r.j.error === 'needs_yes' && r.j.would === 'a1을(를) 지웁니다' && !done.includes('wipe:a1'), r.out);
    r = await cli(['test-app', 'wipe', 'a1', '--yes']);
    t.check('...with --yes: done', r.code === 0 && done.includes('wipe:a1'));

    // ---------- secrets
    const SECRET = 'https://discord.com/api/webhooks/123456/TOKENabcd';
    r = await cli(['test-app', 'hook.add', '알림', '--url', SECRET, '--json', '--by', '시험 에이전트']);
    t.check('a secret argument reaches the app', r.code === 0 && done.includes(`url:${SECRET}`) && r.j.result.urlTail === 'abcd', r.out);
    t.check('...never in the log (****), the agent\'s name is', !logs.some((l) => l.includes('TOKEN')) && logs.some((l) => l.includes('시험 에이전트 · hook.add') && l.includes('--url ****')), logs.filter((l) => l.includes('hook')).join(' | '));
    r = await cli(['test-app', 'hook.add', '둘', SECRET.replace('abcd', 'wxyz')]);
    t.check('...a positional secret too', r.code === 0 && !logs.some((l) => l.includes('TOKENwxyz')));
    r = await cli(['test-app', 'hook.add', '셋', '--url', '@stdin', '--json'], `${SECRET.replace('abcd', 'stdn')}\n`);
    t.check('"@stdin": the value read from standard input (not on the command line)', r.code === 0 && done.includes(`url:${SECRET.replace('abcd', 'stdn')}`), r.out + r.err);

    // ---------- paid starts (user 2026-12-02): a budget, at most a fifth of the wings now - no limit setting in the app
    r = await cli(['test-app', 'run', '--json']);
    t.check('paid without a budget: no_budget, exit 2', r.code === 2 && r.j.error === 'no_budget', r.out);
    r = await cli(['test-app', 'run', '--budget', '201', '--json']);
    t.check('over a fifth of 1000 wings (201 > 200): over_balance_share with wings and max', r.code === 2 && r.j.error === 'over_balance_share' && r.j.wings === 1000 && r.j.max === 200, r.out);
    r = await cli(['test-app', 'run', '--budget', '200', '--json']);
    t.check('exactly a fifth: allowed (at most 20%)', r.code === 0 && done.includes('run:200'), r.out);
    wings = NaN;
    r = await cli(['test-app', 'run', '--budget', '10', '--json']);
    t.check('the wings not read: not_now (never a start on a guess)', r.code === 2 && r.j.error === 'not_now', r.out);
    wings = 1000;
    t.check('no refused paid call ran', done.filter((d) => d.startsWith('run:')).length === 1);
    t.check('the paid calls are in the log as such', logs.some((l) => l.includes('run (날개)') && l.includes('over_balance_share')));

    // ---------- the notice's consent first
    consent = false;
    r = await cli(['test-app', 'echo', 'x', '--json']);
    t.check('before the notice is agreed: needs_user, exit 5', r.code === 5 && r.j.error === 'needs_user' && r.j.what === 'consent', r.out);
    r = await cli(['test-app', 'info', '--json']);
    t.check('...info still answers (consent false in it)', r.code === 0 && r.j.result.consent === false);
    consent = true;

    // ---------- the host's broker
    const hostLogs = [];
    const host = agent.create({
      app: 'host-app', name: '호스트', version: '1.0.0', dir: DIR, program: 'host-app',
      log: (l, s, m, d) => hostLogs.push(`${m} ${d}`),
      broker: { addons: () => [{ id: 'add-on', name: '애드온', installed: '1.0.0', enabled: true }, { id: 'off-one', name: '꺼진 것', installed: '2.0.0', enabled: false }], running: (id) => id === 'add-on' },
      commands: [
        { name: 'addon.check', kind: 'free', args: [{ name: 'id' }], handler: async (a) => ({ checked: a.id }) },
        { name: 'addon.update', kind: 'free', args: [{ name: 'id' }], handler: async (a) => ({ updated: a.id }) },
      ],
    });
    host.start();
    const addOn = agent.create({ app: 'add-on', name: '애드온', version: '1.0.0', commands: [{ name: 'ping', kind: 'read', handler: async () => ({ pong: true }) }] });
    addOn.start();
    t.check('inside the host an add-on opens no port of its own', addOn.port() === null);
    for (let i = 0; i < 50 && !(host.file() && fs.existsSync(host.file())); i++) await wait(50);
    r = await cli(['add-on', 'ping', '--json']);
    t.check('a call to the add-on goes through the host', r.code === 0 && r.j.result.pong === true, r.out + r.err);
    r = await cli(['add-on', 'update.apply', '--json']);
    t.check('an add-on\'s update.* is the host\'s (addon.update with its id)', r.code === 0 && r.j.result.updated === 'add-on', r.out);
    r = await cli(['off-one', 'info', '--json']);
    t.check('a switched-off add-on: not_running, with the host command to switch it on', r.code === 5 && r.j.error === 'not_running' && /addon\.enable off-one/.test(r.j.hint), r.out);
    r = await cli(['apps']);
    t.check('apps: the host, its add-ons (on / off) and the standalone app', r.code === 0 && ['host-app', 'add-on', 'off-one', 'test-app'].every((n) => r.out.includes(n)), r.out);
    addOn.stop();
    r = await cli(['add-on', 'ping', '--json']);
    t.check('stopped: unregistered', r.code === 5 && r.j.error === 'not_running', r.out);
    host.stop();

    // ---------- a developer copy is not picked without --dev
    const devCh = agent.create({ app: 'dev-only', name: '개발 앱', version: '0.0.1', dev: true, dir: DIR, commands: [] });
    devCh.start();
    for (let i = 0; i < 50 && !(devCh.file() && fs.existsSync(devCh.file())); i++) await wait(50);
    t.check('a developer copy: not without --dev', (await cli(['dev-only', 'info', '--json'])).code === 4);
    t.check('...with --dev it is', (await cli(['dev-only', 'info', '--json', '--dev'])).code === 0);
    devCh.stop();

    const f = ch.file();
    ch.stop();
    t.check('stopped: its endpoint file is gone', !fs.existsSync(f));
    r = await cli(['test-app', 'info', '--json']);
    t.check('nothing running: exit 5 not_running', r.code === 5 && r.j && r.j.error === 'not_running', r.out + r.err);
  } catch (e) { t.fail('agent window', e); }
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* */ }
  process.exit(t.done() ? 0 : 1);
})();
