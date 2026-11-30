"""Run a stockpile scenario through the workspace connector wrapper over a JSON-lines pipe."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, TimeoutError
import json
from pathlib import Path
import sys
from threading import Event, Lock, Thread

from stockpile import BRANCH, COLHEN_LOG, COLHEN_WAYPOINT, CRAFT_ITEMS, PRODUCTS, TANNIN, Plan

ROOT = Path(__file__).resolve().parents[2]
COST = 5
MAX_BUDGET = 10_000
POLL = 5
MAX_CRAFT_REQUEST = 2_147_483_647


class End(Exception):
    pass


def validate_budget(budget):
    if type(budget) is not int or not 0 <= budget <= MAX_BUDGET or budget % COST:
        raise End("정령의 날개 한도를 확인할 수 없습니다.")
    return budget


def publish(state, text, **data):
    print(json.dumps({"state": state, "text": text, **data}, ensure_ascii=False), flush=True)


def dialogue(activity):
    flags = activity.get("dialogue") or activity
    return flags.get("IsDialoguePlaying") or flags.get("IsWaitingForSelection")


def make_plan(api, goals, recipes):
    recipes = dict(recipes)
    for name in sorted({PRODUCTS[goal["item"]][0] for goal in goals if goal["item"] in CRAFT_ITEMS}):
        data = api.call("get_craftable_items", name, log=False)
        recipe = next((row for row in api.rows(data) if row.get("DisplayName") == name), None)
        if not recipe or not recipe.get("Ingredients") or not recipe.get("ProducedPerCraft"):
            raise End(f"{name} 제작 레시피를 확인할 수 없습니다.")
        ingredients = Counter()
        for row in recipe["Ingredients"]:
            material, required = row.get("DisplayName"), row.get("Required")
            if not material or type(required) is not int or required < 1:
                raise End(f"{name}의 필요 재료를 확인할 수 없습니다.")
            ingredients[material] += required
        produced = recipe["ProducedPerCraft"]
        if type(produced) is not int or produced < 1:
            raise End(f"{name}의 제작 산출 수량을 확인할 수 없습니다.")
        recipes[name] = {"kind": "craft", "inputs": dict(ingredients), "per_work": produced}
    return Plan(goals, recipes)


class Runner:
    def __init__(self, api, plan, budget, stop, resume, emit=publish):
        self.api, self.plan, self.budget = api, plan, budget
        self.stop, self.resume, self.emit = stop, resume, emit
        self.action_lock = Lock()
        self.cancel_lock = Lock()
        self.pending = None
        self.interrupted = None
        self.attempts = 0
        self.billable_attempts = 0
        self.craft_limits = {}
        self.at_colhen = False
        self.last_progress = None
        self.initial_wings = None
        self.who = api._who()
        if self.who is None:
            raise End("현재 캐릭터를 확인할 수 없습니다.")
        self.initial_wings = self.wings()

    def validate_character(self, allow_loading=False):
        now = self.api._who()
        if now == self.who:
            return True
        if now is None and allow_loading:
            return False
        raise End("캐릭터나 접속 상태가 바뀌었습니다.")

    def read(self, command, body=None):
        return self.api.call(command, body, log=False)

    def rows(self, command, body=None):
        data = self.api.payload_list(self.read(command, body))
        if data is None:
            raise End(f"{command} 응답을 확인할 수 없습니다.")
        return data

    def wings(self):
        for row in self.rows("get_currencies"):
            if row.get("DisplayName") == self.api.WING and isinstance(row.get("Amount"), int):
                return row["Amount"]
        raise End("정령의 날개 잔액을 확인할 수 없습니다.")

    def activity(self):
        return self.read("get_activity")

    def snapshot(self):
        self.validate_character()
        stock, usable = Counter(), Counter()
        for row in self.rows("get_items"):
            if row.get("Location") not in ("inventory", "character_storage", "account_storage"):
                continue
            name, count = row.get("DisplayName"), row.get("Count") or 0
            if name and isinstance(count, int) and count > 0:
                stock[name] += count
                if not row.get("IsLocked"):
                    usable[name] += count
        works = self.rows("get_altering_works")
        self.last_stock = stock
        progress = self.plan.progress(stock)
        if progress != self.last_progress:
            self.last_progress = progress
            self.emit("progress", "", percent=progress)
        return stock, usable, works

    def available(self, command, field, name):
        return any(row.get("DisplayName") == name and row.get(field) for row in self.rows(command, name))

    def choose(self, filling=False, snapshot=None, gathering_active=False):
        return self.plan.next(*(snapshot if snapshot is not None else self.snapshot()),
                              self.alterable,
                              lambda name: self.available("get_gatherable_items", "ToolOk", name), filling,
                              lambda name: self.available("get_craftable_items", "Craftable", name), self.at_colhen,
                              gathering_active)

    def alterable(self, name, after_collection):
        return any(row.get("DisplayName") == name and (row.get("Alterable") or (
            after_collection and row.get("Reason") in ("not_enough_ingredient", "queue_full")))
            for row in self.rows("get_alterable_items", name))

    def action(self, command, body=None, paid=False, dispatched=None):
        self.validate_character()
        if paid:
            if (self.billable_attempts + 1) * COST > self.budget or self.wings() < COST:
                raise End("정령의 날개 한도 또는 잔액에 도달했습니다.")
            self.validate_character()
        finished = Event()
        with self.action_lock:
            if self.stop.is_set():
                raise End("시나리오를 중지했습니다.")
            if paid:
                self.attempts += 1
                self.billable_attempts += 1
            self.pending = finished
            if dispatched is not None:
                dispatched.set()
        try:
            result = self.api.call(command, body, allow_error=True)
        finally:
            with self.action_lock:
                self.pending = None
                finished.set()
        if not isinstance(result, dict):
            raise End(f"{command} 결과를 확인할 수 없습니다.")
        return result

    def interrupt(self, *, force=False):
        with self.cancel_lock:
            with self.action_lock:
                pending = self.pending
            if pending is None or pending is self.interrupted or (self.stop.is_set() and not force):
                return
            self.validate_character()
            if pending.is_set():
                return
            result = self.api.call("stop_action", allow_error=True)
            if not isinstance(result, dict):
                raise End("중단 응답을 확인할 수 없습니다.")
            if not result.get("error"):
                self.interrupted = pending
            return result

    def force_stop(self):
        self.stop.set()
        with self.action_lock:
            pending = self.pending
        if pending is None:
            return
        try:
            for attempt in range(3):
                result = self.interrupt(force=True)
                if result is None or not result.get("error"):
                    return
                if result["error"] != "invalid_state" or attempt == 2:
                    break
                if pending.wait(.35):
                    return
        except (End, self.api.MMError) as error:
            if not pending.is_set():
                self.emit("stop-warning", f"중단 요청을 확인할 수 없습니다. 현재 작업이 끝나기를 기다립니다. ({error})")
            return
        if not pending.is_set():
            self.emit("stop-warning", "게임에서 현재 작업을 중단할 수 없어 완료를 기다립니다.")

    def pause(self, kind, observable=False):
        self.at_colhen = False
        self.resume.clear()
        text = "게임 로딩을 기다립니다." if kind == "loading" else "게임 화면의 팝업을 닫아 주세요."
        self.emit("blocked", text, kind=kind, manual=not observable)
        while not self.stop.wait(POLL):
            if not self.validate_character(allow_loading=True):
                continue
            if dialogue(self.activity()):
                continue
            if observable or self.resume.is_set():
                self.emit("running", "시나리오를 다시 진행합니다.")
                return

    def inspect(self, result, action):
        error = result.get("error")
        if error == "blocked":
            kind = result.get("kind") or "unknown"
            if action.kind == "alter" and kind != "continuous_run_limit":
                rows = self.rows("get_altering_works")
                product = self.plan.names[action.name]
                facility = self.plan.recipes[product]["facility"]
                if sum(row.get("FacilityName") == facility for row in rows) >= 7:
                    return
            self.pause(kind, observable=kind == "loading" or (
                kind != "continuous_run_limit" and bool(dialogue(self.activity()))))
        elif error or result.get("result") in ("stopped_by_user", "stopped"):
            raise End(f"{action.name} · {result.get('message') or error or '게임에서 중지됨'}")
        elif action.kind == "alter" and result.get("result") != "started":
            raise End(f"{action.name} 가공 등록 결과를 확인할 수 없습니다.")
        elif action.kind == "gather" and not result.get("gained"):
            raise End(f"{action.name} 채집 수량을 확인할 수 없습니다.")

    def gather(self, executor, action):
        starting_count = self.last_stock[action.name]
        if action.name not in (COLHEN_WAYPOINT, COLHEN_LOG) or action.route == "via":
            self.at_colhen = False
        dispatched = Event()
        future = executor.submit(self.action, "execute_gathering", {"displayName": action.name}, True, dispatched)
        interrupted = False
        try:
            while not future.done():
                try:
                    future.result(timeout=POLL)
                except TimeoutError:
                    if interrupted or not dispatched.is_set() or self.stop.is_set():
                        continue
                    snapshot = self.snapshot()
                    next_action = self.choose(snapshot=snapshot, gathering_active=True)
                    if (next_action.kind in ("collect", "alter", "craft", "done")
                            or self.gather_done(action, snapshot)):
                        stopped = self.interrupt()
                        interrupted = stopped is not None and not stopped.get("error")
            result = future.result()
        except self.api.MMError as error:
            if not (interrupted or self.stop.is_set()) or "execute_gathering -> exit 3 (" not in str(error):
                raise
            result = {"error": "canceled"}
        finally:
            if dispatched.is_set() and not future.done() and not interrupted:
                self.interrupt()
        if self.stop.is_set():
            return
        if not interrupted or result.get("error") not in ("canceled", None):
            self.inspect(result, action)
        if (action.name == COLHEN_WAYPOINT and (action.route == "via" or any(
                    self.plan.gather_modes.get(name) == "fast" for name in (BRANCH, TANNIN)))
                and result.get("error") in ("canceled", None) and not self.stop.is_set()):
            gained = self.snapshot()[0][action.name] > starting_count
            if gained:
                self.at_colhen = self.read("get_current_environment").get("GameSpaceDisplayName") == "콜헨"
                if action.route == "via" and not self.at_colhen:
                    raise End("상급 통나무+를 채집했지만 콜헨 도착을 확인할 수 없습니다.")

    def gather_done(self, action, snapshot):
        _, usable, _ = snapshot
        tracked = action.byproduct or action.name
        shortage = self.plan.gathering(*snapshot)[0]
        return tracked not in shortage or (action.count > 0 and usable[action.name] >= action.count)

    def craft(self, action):
        bag = self.read("get_inventory")
        current = bag.get("CurrentInventoryWeightAsDecimal", bag.get("CurrentInventoryWeight"))
        limit = bag.get("MaxInventoryWeightAsDecimal", bag.get("MaxInventoryWeight"))
        if not isinstance(current, (int, float)) or not isinstance(limit, (int, float)) or limit <= 0:
            raise End("제작 전 가방 무게를 확인할 수 없습니다.")
        if current >= limit:
            raise End("가방이 가득 찼습니다.")
        count = min(action.count, self.craft_limits.get(action.name, MAX_CRAFT_REQUEST))
        before = self.last_stock[action.name]
        result = self.action("execute_crafting", {"displayName": action.name, "craftCount": count}, paid=True)
        if self.stop.is_set():
            return
        ceiling = result.get("maxCount")
        if result.get("error") == "invalid_count" and type(ceiling) is int and 0 < ceiling < count:
            # The connector rejects a count above the facility limit before spending wings.
            self.billable_attempts -= 1
            self.craft_limits[action.name] = ceiling
            return
        self.inspect(result, action)
        if result.get("error") == "blocked" or self.stop.is_set():
            return
        if result.get("result") != "completed":
            raise End(f"{action.name} 제작 결과를 확인할 수 없습니다.")
        if self.snapshot()[0][action.name] <= before and not self.stop.wait(POLL):
            if self.snapshot()[0][action.name] <= before:
                raise End(f"{action.name} 제작 후 재고 증가를 확인할 수 없습니다.")

    def run(self):
        filling = True
        notified_powder = 0
        with ThreadPoolExecutor(max_workers=1) as executor:
            while not self.stop.is_set():
                if dialogue(self.activity()):
                    self.pause("dialogue", observable=True)
                    continue
                snapshot = self.snapshot()
                action = self.choose(filling, snapshot)
                if action.kind == "done":
                    return "비축 목표를 달성했습니다."
                if action.kind == "stalled":
                    if action.name == TANNIN:
                        return f"타닌 가루가 {action.count}개 부족합니다. 나뭇가지를 직접 분해한 뒤 다시 시작해 주세요."
                    if action.name:
                        return f"{action.name} 부산물을 얻을 수 있는 채집 대상을 시나리오에서 찾지 못했습니다."
                    return "진행할 수 있는 제작·가공·채집이 없습니다."
                if action.kind == "decompose" and action.count != notified_powder:
                    notified_powder = action.count
                    self.emit("manual", f"타닌 가루가 {action.count}개 부족합니다. 나뭇가지를 직접 분해해 주세요.")
                if action.kind in ("wait", "decompose"):
                    self.emit("work", "", path=self.plan.task_path(action, *snapshot))
                    filling = False
                    self.stop.wait(POLL)
                    continue
                label = {"alter": "가공 등록", "collect": "수령", "gather": "채집", "craft": "제작"}[action.kind]
                self.emit("running", f"{action.name} · {label}", path=self.plan.task_path(action, *snapshot))
                if action.kind == "gather":
                    filling = False
                    self.gather(executor, action)
                elif action.kind == "craft":
                    self.at_colhen = False
                    self.craft(action)
                else:
                    self.at_colhen = False
                    command = "execute_altering" if action.kind == "alter" else "complete_altering_work"
                    result = self.action(command, {"displayName": action.name}, action.kind == "alter")
                    if self.stop.is_set():
                        break
                    self.inspect(result, action)
                    product = self.plan.names.get(action.name)
                    if filling is not True and product:
                        filling = self.plan.recipes[product]["facility"]
        return "시나리오를 중지했습니다."


def main():
    sys.path.insert(0, str(ROOT / "tools"))
    import mmlib
    stream = open(sys.stdin.fileno(), "rb", buffering=0, closefd=False)
    request = json.loads(stream.readline())
    stop, resume = Event(), Event()
    runner = None

    def commands():
        for line in stream:
            if line.strip() in (b"finish", b"stop"):
                stop.set()
            if line.strip() == b"force":
                stop.set()
                if runner is not None:
                    runner.force_stop()
            if line.strip() == b"resume":
                resume.set()
        stop.set()

    Thread(target=commands, daemon=True).start()
    path = ROOT / "scroll-widget" / "src" / "catalog.json"
    recipes = json.loads(path.read_text(encoding="utf-8"))["alter_recipes"]
    goals = [goal for goal in request["goals"] if goal.get("enabled", True) is not False]
    if not goals:
        raise End("실행할 목표를 선택해 주세요.")
    if "--plan-only" in sys.argv[1:]:
        plan = make_plan(mmlib, goals, recipes)
        runner = Runner(mmlib, plan, 0, stop, resume, lambda *_args, **_data: None)
        stock, usable, works = runner.snapshot()
        action = runner.choose(True, (stock, usable, works))
        publish("plan", "읽기 전용 계획", action=action.__dict__, stock={n: stock[n] for n in plan.targets})
        return
    budget = validate_budget(request["budget"])
    spent = None
    with mmlib.driving("agent:relentless", "비축 시나리오", wait=0):
        plan = make_plan(mmlib, goals, recipes)
        runner = Runner(mmlib, plan, budget, stop, resume)
        try:
            result = runner.run()
        except (End, mmlib.MMError, mmlib.GameError) as error:
            result = "시나리오를 중지했습니다." if stop.is_set() else str(error)
        finally:
            with runner.cancel_lock:
                pass
            try:
                runner.validate_character()
                spent = max(0, runner.initial_wings - runner.wings()) if runner.attempts else 0
            except (End, mmlib.MMError, mmlib.GameError):
                pass
    publish("ended", result, spent=spent, attempts=runner.attempts)


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except Exception as error:
        publish("ended", str(error), spent=None)
