// agent-commands.js - this app's commands on the AI agent channel (user 2026-12-02; common contract:
// docs/agent-channel-design.md, the server · tokens · audit · common commands are shared/agent.js). Pure: everything the
// app holds comes in through deps, so the commands are tested without Electron, the game or the network.
//
// - read: status · scenarios · progress · wings · webhooks · recipes · limits
// - free: stop · resume · scenario.select / save / delete · webhook.add / edit / delete / test
// - paid: start - the one way an agent spends wings. --budget is required and may be at most 20 % of the wings held
//   right now (a free get_currencies). No stored agent limit (user 12-02): how much an agent may use is the user's word to
//   the agent. Any refusal sends nothing and spends nothing.
// - never here (people only): closing an in-game popup, picking a revive option, the notice.
// - a webhook address is write-only (secret): answers give urlSet + the last 4 characters, the log the name only.
'use strict';

const crypto = require('node:crypto');
const scenarioModel = require('./scenario-model');
const webhook = require('./webhook');

const MAX_BUDGET = 10000;
const STEP = 5;
const BALANCE_SHARE = 0.2;

// a refusal: shared/agent.js fail(code, message, extra) when the app hands it in (deps.fail - the exit code follows the
// code there), this stand-in otherwise (tests)
class AgentError extends Error {
  constructor(code, message, extra = {}) { super(message); Object.assign(this, { code, extra }); }
}
let failWith = (code, message, extra) => new AgentError(code, message, extra);
const fail = (code, message, extra) => { throw failWith(code, message, extra); };

// the largest budget (a multiple of STEP) within ceiling
const largestWithin = (ceiling) => { const n = Math.max(0, Math.floor(ceiling)); return n - (n % STEP); };
const tail = (url) => (typeof url === 'string' && url.length >= 4 ? url.slice(-4) : '');
const hookView = (hook) => ({ id: hook.id, type: hook.type, name: hook.name, on: hook.on, urlSet: !!hook.url, urlTail: tail(hook.url) });
const hookLabel = (hook) => hook.name || webhook.TYPES[hook.type]?.label || '웹훅';

function budgetOf(raw) {
  if (raw === undefined || raw === null || raw === '') fail('no_budget', '--budget(이번 실행에 쓸 날개 상한)을 주세요.');
  const budget = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (!Number.isSafeInteger(budget) || budget < 0 || budget > MAX_BUDGET || budget % STEP) {
    fail('bad_args', `--budget는 0~${MAX_BUDGET.toLocaleString('ko-KR')} 사이 ${STEP} 단위입니다.`);
  }
  return budget;
}

const on = (value) => {
  if (value === undefined) return undefined;
  if (value === true || value === 'on' || value === 'true') return true;
  if (value === false || value === 'off' || value === 'false') return false;
  return fail('bad_args', '--on은 on 또는 off입니다.');
};

// deps:
//   state() -> { active, busy, blocked, stopping, needsResume, pause: {kind, text, quiet, next, tries} | null, note,
//               workPath, percent, scenario, startedAt, run: { budget, by, startBalance, attempts, billable } | null }
//   scenarios() -> { selected, entries }; saveScenarios(next) (validated here first)
//   start(entry, budget, by) -> true when the run started; stop(force); resume()
//   hooks() -> { hooks }; saveHooks(next, note); testHook(hook) -> Promise<{ ok, text }>
//   balance() -> Promise<number> (free get_currencies)
//   log(level, text) - the app log (the shared audit line is separate)
function create(deps) {
  if (deps.fail) failWith = deps.fail;
  const busyGuard = (what) => { if (deps.state().busy) fail('busy', `시나리오가 실행 중이라 ${what}할 수 없습니다. 먼저 stop 하세요.`); };
  const entryOf = (id) => {
    const list = deps.scenarios();
    const entry = list.entries.find((e) => e.id === id);
    if (!entry) fail('bad_args', `시나리오 ${id}을(를) 찾을 수 없습니다. scenarios로 목록을 보세요.`);
    return entry;
  };
  const hookOf = (id) => {
    const hook = deps.hooks().hooks.find((h) => h.id === id);
    if (!hook) fail('bad_args', `웹훅 ${id}을(를) 찾을 수 없습니다. webhooks로 목록을 보세요.`);
    return hook;
  };
  // the dialog's own validation (webhook.validate): old domains -> discord.com, the message never holds the address
  const saveHooks = (next, note) => {
    let valid;
    try { valid = webhook.validate(next); } catch (error) { fail('bad_args', error.message); }
    deps.saveHooks(valid, note);
    return valid;
  };

  const commands = [
    { name: 'status', kind: 'read', summary: '실행 상태 · 일시 중지 이유 · 툴팁 줄 · 현재 작업',
      returns: '{ active, state: idle|running|paused|stopping, pause, note, workPath, scenario }',
      notes: ['pause.kind: retry · weight · loading · dialogue. pause.quiet = 저절로 풀리는 다시 시도', '팝업 닫기 · 부활 선택은 사람만'],
      handler: () => {
        const s = deps.state();
        const state = !s.busy && !s.active ? 'idle' : s.stopping ? 'stopping' : s.blocked ? 'paused' : 'running';
        return { active: s.active, state, stopping: s.stopping ?? null, pause: s.blocked ? s.pause ?? null : null,
          needsPerson: !!s.needsResume, note: s.note || '', workPath: s.workPath ?? [], scenario: s.scenario ?? null };
      } },
    { name: 'scenarios', kind: 'read', summary: '시나리오 목록과 선택된 것',
      returns: '{ selected, entries: [{ id, name, goals: [{ item, label, quantity, options, enabled }] }] }',
      handler: () => {
        const list = deps.scenarios();
        return { selected: list.selected, entries: list.entries.map((e) => ({ id: e.id, name: e.name,
          goals: e.goals.map((g) => ({ ...g, label: scenarioModel.ITEMS[g.item]?.label ?? g.item, enabled: g.enabled !== false })) })) };
      } },
    { name: 'progress', kind: 'read', summary: '진행률 · 시나리오 · 시작 시각',
      returns: '{ running, percent, scenario, startedAt }',
      handler: () => {
        const s = deps.state();
        return { running: !!s.busy, percent: s.percent ?? null, scenario: s.scenario ?? null, startedAt: s.startedAt ?? null };
      } },
    { name: 'wings', kind: 'read', summary: '이번 실행의 날개: 한도 · 유료 시도 · 추정 · 시작 잔액',
      returns: '{ running, budget, attempts, billable, estimate, startBalance, by }',
      notes: ['estimate = 한도 계산에 든 시도 × 5(차감 없던 거절 제외). 실측은 끝날 때 앱 로그 · 웹훅에'],
      handler: () => {
        const run = deps.state().run;
        if (!run) return { running: false };
        return { running: true, budget: run.budget, attempts: run.attempts ?? 0, billable: run.billable ?? 0,
          estimate: (run.billable ?? 0) * 5, startBalance: run.startBalance ?? null, by: run.by ?? null };
      } },
    { name: 'recipes', kind: 'read', summary: '지원 품목과 선택지(scenario.save에 쓰는 값)',
      returns: '[{ item, label, craft, options: [{ id, label, parent, disabled, modes }] }]',
      handler: () => Object.entries(scenarioModel.ITEMS).map(([item, def]) => ({ item, label: def.label, craft: !!def.craft,
        options: def.options.map(({ id, label, parent, disabled, modes }) => ({ id, label, ...(parent && { parent }),
          ...(disabled && { disabled: true }), ...(modes && { modes }) })) })) },
    { name: 'limits', kind: 'read', summary: 'start --budget의 규칙: 범위 · 단위 · 보유 날개 대비 비율',
      returns: '{ max, step, balanceShare }',
      notes: ['budget ≤ 지금 보유 날개 × balanceShare (start 때 무료 조회로 잼)'],
      handler: () => ({ max: MAX_BUDGET, step: STEP, balanceShare: BALANCE_SHARE }) },

    { name: 'stop', kind: 'free', summary: '한 번 = 지금 작업 끝나고 멈춤, --force = 게임에 즉시 중단 요청(무료)',
      args: [{ name: 'force', type: 'bool', doc: '즉시 중단' }], returns: '{ stopping: finish|force }',
      handler: (args) => {
        if (!deps.state().busy) fail('not_now', '실행 중인 시나리오가 없습니다.');
        const force = args.force === true || args.force === 'true';
        deps.stop(force);
        return { stopping: force ? 'force' : 'finish' };
      } },
    { name: 'resume', kind: 'free', summary: '일시 중지 중 바로 다시 시도(☰ 인게임 팝업 닫고 재개와 같음)',
      returns: '{ resumed: true }', human_only_parts: ['게임 팝업 닫기', '부활 선택'],
      notes: ['팝업이 아직 열려 있으면 다시 막히고 그대로 기다립니다'],
      handler: () => {
        const s = deps.state();
        if (!s.busy || !s.blocked) fail('not_now', '일시 중지 중이 아닙니다.');
        deps.resume();
        return { resumed: true };
      } },
    { name: 'scenario.select', kind: 'free', summary: '사용할 시나리오 고르기',
      args: [{ name: 'id', type: 'string', required: true }], returns: '{ selected }',
      handler: (args) => {
        busyGuard('바꿀');
        entryOf(args.id);
        deps.saveScenarios({ ...deps.scenarios(), selected: args.id });
        return { selected: args.id };
      } },
    { name: 'scenario.save', kind: 'free', summary: '시나리오 추가 · 수정(편집 화면과 같은 검증)',
      args: [{ name: 'id', type: 'string', doc: '없으면 새로 만듦' }, { name: 'name', type: 'string', required: true },
        { name: 'goals', type: 'string', required: true, doc: '[{ item, quantity, options:[id…], enabled?, gatherModes? }] — recipes 참고 · 아무 품목: { type: "stockpile"|"count", item, method, quantity, options:["c:"|"a:"|"g:"+이름] } · 양산: { type: "mass", item, method: "craft"|"alter", options:["c:"|"a:"+이름] } (수량 없음, 목록 끝)' },
        { name: 'select', type: 'bool', doc: '저장하고 선택' }],
      returns: '{ id, name, goals }',
      handler: (args) => {
        busyGuard('편집');
        let goals = args.goals;
        if (typeof goals === 'string') { try { goals = JSON.parse(goals); } catch { fail('bad_args', 'goals는 JSON 배열입니다.'); } }
        if (!Array.isArray(goals)) fail('bad_args', 'goals는 JSON 배열입니다.');
        const list = deps.scenarios();
        const id = args.id ?? `agent-${crypto.randomUUID()}`;
        if (args.id) entryOf(args.id);
        const entry = { id, name: args.name, goals: goals.map((g) => ({ type: scenarioModel.STOCK, ...g })) };
        const entries = args.id ? list.entries.map((e) => (e.id === id ? entry : e)) : [...list.entries, entry];
        const selected = args.select === true || args.select === 'true' || list.selected === null ? id : list.selected;
        let valid;
        try { valid = scenarioModel.validate({ selected, entries }); } catch (error) { fail('bad_args', error.message); }
        deps.saveScenarios(valid);
        return valid.entries.find((e) => e.id === id);
      } },
    { name: 'scenario.delete', kind: 'free', summary: '시나리오 삭제', requiresConfirm: true,
      args: [{ name: 'id', type: 'string', required: true }], returns: '{ deleted, selected }',
      preview: (args) => `시나리오 「${entryOf(args.id).name}」을(를) 지웁니다.`,
      handler: (args) => {
        busyGuard('삭제');
        const gone = entryOf(args.id);
        const list = deps.scenarios();
        const entries = list.entries.filter((e) => e.id !== args.id);
        const selected = list.selected === args.id ? entries[0]?.id ?? null : list.selected;
        deps.saveScenarios(scenarioModel.validate({ selected, entries }));
        return { deleted: gone.name, selected };
      } },

    { name: 'webhooks', kind: 'read', summary: '웹훅 목록(주소는 내보내지 않음: 설정됨 + 끝 4자)',
      returns: '[{ id, type, name, on, urlSet, urlTail }]', handler: () => deps.hooks().hooks.map(hookView) },
    { name: 'webhook.add', kind: 'free', summary: '웹훅 추가(디스코드)',
      args: [{ name: 'type', type: 'string', doc: '지금은 discord만(기본)' }, { name: 'name', type: 'string' },
        { name: 'url', type: 'string', required: true, secret: true, doc: 'https://discord.com/api/webhooks/… — 쓰기만' },
        { name: 'on', type: 'string', doc: 'on | off (기본 on)' }],
      returns: '{ id, type, name, on, urlSet, urlTail }',
      handler: (args) => {
        const current = deps.hooks().hooks;
        if (current.length >= webhook.MAX_HOOKS) fail('not_now', `웹훅은 ${webhook.MAX_HOOKS}개까지입니다.`);
        const hook = { id: crypto.randomUUID(), type: args.type ?? 'discord', name: args.name ?? '', url: args.url ?? '', on: on(args.on) ?? true };
        const saved = saveHooks({ hooks: [...current, hook] }, `웹훅 추가 · ${hookLabel(hook)}`);
        return hookView(saved.hooks.at(-1));
      } },
    { name: 'webhook.edit', kind: 'free', summary: '웹훅 이름 · 주소 · 켜짐 바꾸기',
      args: [{ name: 'id', type: 'string', required: true }, { name: 'name', type: 'string' },
        { name: 'url', type: 'string', secret: true, doc: '쓰기만' }, { name: 'on', type: 'string', doc: 'on | off' }],
      returns: '{ id, type, name, on, urlSet, urlTail }',
      handler: (args) => {
        const old = hookOf(args.id);
        const hook = { ...old, ...(args.name !== undefined && { name: args.name }), ...(args.url !== undefined && { url: args.url }),
          ...(on(args.on) !== undefined && { on: on(args.on) }) };
        const saved = saveHooks({ hooks: deps.hooks().hooks.map((h) => (h.id === old.id ? hook : h)) }, `웹훅 수정 · ${hookLabel(hook)}`);
        return hookView(saved.hooks.find((h) => h.id === old.id));
      } },
    { name: 'webhook.delete', kind: 'free', summary: '웹훅 삭제', requiresConfirm: true,
      args: [{ name: 'id', type: 'string', required: true }], returns: '{ deleted }',
      preview: (args) => `웹훅 「${hookLabel(hookOf(args.id))}」을(를) 지웁니다(주소도 함께).`,
      handler: (args) => {
        const gone = hookOf(args.id);
        saveHooks({ hooks: deps.hooks().hooks.filter((h) => h.id !== gone.id) }, `웹훅 삭제 · ${hookLabel(gone)}`);
        return { deleted: hookLabel(gone) };
      } },
    { name: 'webhook.test', kind: 'free', summary: '저장된 웹훅으로 시험 알림 보내기(discord.com으로 나감)',
      args: [{ name: 'id', type: 'string', required: true }], returns: '{ ok, text }',
      notes: ['외부 전송'],
      handler: async (args) => deps.testHook(hookOf(args.id)) },

    { name: 'start', kind: 'paid', budgetArg: 'budget', summary: '선택된(또는 --scenario) 시나리오 시작 — 날개 상한 --budget 필수',
      args: [{ name: 'budget', type: 'number', doc: '필수 — 없으면 no_budget. ' +  `0~${MAX_BUDGET}, ${STEP} 단위, 기본값 없음` },
        { name: 'scenario', type: 'string', doc: '시나리오 id(없으면 선택된 것)' }],
      returns: '{ started: true, scenario, budget, balance }',
      human_only_parts: ['보유 날개의 20%를 넘는 실행(화면의 실행 확인 창에서 사람이)', '게임 팝업 닫기 · 부활 선택'],
      notes: ['거절은 모두 exit 2, 날개 0: no_budget · bad_args · over_balance_share · busy · not_now',
        `budget ≤ 지금 보유 날개의 ${BALANCE_SHARE * 100}%(무료 조회로 그 자리에서 잼)`,
        '다시 시도에 쓴 날개도 budget에 듦. budget에 닿으면 스스로 멈춤'],
      handler: async (args, ctx = {}) => {
        const budget = budgetOf(args.budget);
        busyGuard('시작');
        const entry = args.scenario ? entryOf(args.scenario) : deps.scenarios().entries.find((e) => e.id === deps.scenarios().selected);
        if (!entry || !scenarioModel.activeGoals(entry).length) fail('not_now', '실행할 목표가 있는 시나리오가 없습니다.');
        let balance;
        try { balance = await deps.balance(); } catch (error) {
          fail('not_now', `정령의 날개 잔액을 확인하지 못했습니다(${error?.message ?? error}). 게임과 MM AI 에이전트 설정을 확인해 주세요.`);
        }
        if (!Number.isSafeInteger(balance)) fail('not_now', '정령의 날개 잔액을 확인하지 못했습니다.');
        if (budget > balance * BALANCE_SHARE) {
          fail('over_balance_share', `budget은 지금 보유 날개(${balance.toLocaleString('ko-KR')})의 ${BALANCE_SHARE * 100}% 이하여야 합니다.`,
            { requested: budget, balance, max: largestWithin(balance * BALANCE_SHARE) });
        }
        busyGuard('시작');
        if (!deps.start(entry, budget, ctx.by ?? 'agent', balance)) fail('busy', '시나리오를 시작하지 못했습니다(이미 실행 중).');
        return { started: true, scenario: { id: entry.id, name: entry.name }, budget, balance };
      } },
  ];
  return commands;
}

module.exports = { create, AgentError, MAX_BUDGET, STEP, BALANCE_SHARE, hookView };
