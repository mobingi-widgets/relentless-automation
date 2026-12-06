// words.js - what the user reads when the game refuses (user 2026-12-01: never the game's English text on screen).
// Known refusal codes get Korean; an unknown one gets a general line, and the game's own text goes only to the app log's
// detail (the status line's `detail`).
'use strict';

const REFUSALS = {
  loading: '게임 로딩 중입니다.',
  no_completed_work: '수령할 완료 가공이 없습니다.',
  no_completed_work_at_facility: '수령할 완료 가공이 없습니다.',
  not_completed_yet: '가공이 아직 끝나지 않았습니다.',
  no_altering: '진행 중인 가공이 없습니다.',
  facility_not_found: '가공 시설을 찾을 수 없습니다.',
  not_found: '대상을 찾을 수 없습니다.',
  not_enough_currency: '정령의 날개가 부족합니다.',
  cost_payment_failed: '정령의 날개를 쓰지 못했습니다.',
  not_enough_ingredient: '재료가 부족합니다.',
  ingredient_locked: '잠긴 재료가 있습니다.',
  crafting_locked: '아직 제작할 수 없는 품목입니다.',
  insufficient_transfer_cost: '창고 재료를 쓰는 수수료(분해된 장비 부품)가 부족합니다.',
  insufficient_living_skill_level: '생활 스킬 레벨이 부족합니다.',
  insufficient_facility_level: '시설 레벨이 부족합니다.',
  insufficient_decor_score: '장식 점수가 부족합니다.',
  overweight: '가방이 너무 무겁습니다.',
  not_in_field: '집 안에서는 할 수 없습니다. 필드로 나가 주세요.',
  invalid_state: '지금 상태에서는 할 수 없습니다.',
  not_available: '지금은 할 수 없습니다.',
  invalid_count: '요청 수량을 게임이 받지 않았습니다.',
  invalid_body: '요청 형식을 게임이 받지 않았습니다.',
  queue_full: '가공 대기열이 가득 찼습니다.',
  timeout: '게임에서 결과를 확인하지 못했습니다(시간 초과).',
  canceled: '게임에서 취소되었습니다.',
  blocked: '게임 화면의 팝업 때문에 멈췄습니다.',
};
// refusals that clear by waiting: the runner pauses and tries again (runner.js retry), for any command. The collect's
// "nothing finished" is one too, for a collect only (runner.js COLLECT_NOT_READY).
// invalid_state / not_available: "not now" (a popup open, …) - user 12-01: pause until it clears, not end.
const TRANSIENT = new Set(['loading', 'timeout', 'invalid_state', 'not_available']);

const EXITS = {
  2: '커넥터 요청 형식 오류입니다.',
  3: '게임에서 취소되었습니다.',
  4: '커넥터가 모르는 명령입니다. 게임을 업데이트해 주세요.',
  5: '게임 연결이 끊겼습니다. 게임 실행과 MM AI 에이전트 설정을 확인해 주세요.',
};

// a game result's refusal -> { text, detail } (detail: the game's own words, for the app log only)
function refusal(result) {
  const error = result?.error;
  const raw = [error, result?.message].filter(Boolean).join(': ');
  if (!error && ['stopped_by_user', 'stopped'].includes(result?.result)) return { text: '게임에서 이동을 멈췄습니다.', detail: raw || result.result };
  return { text: REFUSALS[error] ?? '게임이 요청을 거절했습니다.', detail: raw || null };
}

// a connector error (MMError / GameError, whose messages carry the command and the game's English) -> { text, detail }
function failure(error) {
  const message = String(error?.message ?? error);
  // no exe: where it looked (findcli.js) - and the way out (우클릭 → 커넥터 위치 지정…, main.js)
  if (error?.searched !== undefined) return { text: 'AI 커넥터를 찾지 못했습니다 · 우클릭 → 커넥터 위치 지정…', detail: error.searched || null, noexe: true };
  if (error?.code && typeof error.code === 'string') return { text: REFUSALS[error.code] ?? '게임이 요청을 거절했습니다.', detail: message };
  const exit = /-> exit (\d+) \(/.exec(message);
  if (exit) return { text: EXITS[exit[1]] ?? '커넥터를 실행하지 못했습니다.', detail: message };
  if (/[A-Za-z]{4,}/.test(message.replace(/MabinogiMobile_CLI\.exe|get_\w+|execute_\w+|complete_altering_work|stop_action/g, ''))) {
    return { text: '게임 응답을 확인하지 못했습니다.', detail: message };
  }
  return { text: message, detail: null };
}

module.exports = { REFUSALS, TRANSIENT, refusal, failure };
