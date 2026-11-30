import json
from collections import Counter
from pathlib import Path
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "relentless-automation" / "src"))
from stockpile import ALTER_RECIPES, Action, Plan
from scenario_runner import End, Runner, make_plan, validate_budget

RECIPES = json.loads((ROOT / "scroll-widget/src/catalog.json").read_text(encoding="utf8"))["alter_recipes"]
METAL = "금속 가공 시설"
TEXTILE = "옷감 가공 시설"
STEEL = {"item": "steel", "quantity": 90, "options": ["iron", "iron-ore", "coal"]}
CLOTH = {"item": "cloth", "quantity": 72, "options": ["cloth", "cloth-wool", "wool"]}
KIT_NAME = "전문 캠프파이어 키트"
KIT = {"item": "campfire-kit", "quantity": 4, "options": ["branch", "log-plus", "stone"]}
KIT_INPUTS = {"나뭇가지": 5, "상급 통나무+": 4, "돌멩이": 10}
KIT_RECIPE = {"kind": "craft", "per_work": 1, "inputs": KIT_INPUTS}
WOOD = {"item": "wood-plus", "quantity": 3, "options": ["sap", "wood", "log"]}
LEATHER = {"item": "leather-plus", "quantity": 3, "options": ["tannin", "leather", "hide"]}


def queue(facility, display, completed, count=7):
    return [{"DisplayName": display, "FacilityName": facility, "IsCompleted": completed} for _ in range(count)]


class Planning(unittest.TestCase):
    def test_wait_tooltip_counts_the_shown_facilitys_unfinished_queue(self):
        works = [
            {**queue(METAL, "강철괴", False, 1)[0], "RemainingSeconds": 42},
            {**queue(METAL, "철괴(철 광석)", False, 1)[0], "RemainingSeconds": 30},
            {**queue(METAL, "강철괴", True, 1)[0], "RemainingSeconds": 0},
            {**queue(TEXTILE, "옷감+", False, 1)[0], "RemainingSeconds": 200},
        ]
        plan = Plan([STEEL, CLOTH], RECIPES)
        stock = Counter()
        self.assertEqual(plan.task_path(Action("wait"), stock, stock, works), ["강철괴 (3개) 가공 완료 대기 중 (1m)"])
        self.assertEqual(plan.task_path(Action("wait"), stock, stock, works[:1]), ["강철괴 (3개) 가공 완료 대기 중 (42s)"])
        for seconds, duration in [(3599, "59m"), (3600, "1h"), (86399, "23h"), (86400, "1d")]:
            with self.subTest(seconds=seconds):
                works[0]["RemainingSeconds"] = seconds
                self.assertEqual(plan.task_path(Action("wait"), stock, stock, works[:1]),
                                 [f"강철괴 (3개) 가공 완료 대기 중 ({duration})"])
        del works[1]["RemainingSeconds"]
        self.assertEqual(plan.task_path(Action("wait"), stock, stock, works), ["강철괴 (3개) 가공 완료 대기 중"])

    def test_advanced_material_targets_plan_their_longest_ready_work_first(self):
        cases = [
            ('upper-leather', '상급 가죽', ['leather-plus', 'leather'], {'상급 생가죽': 15, '가죽+': 3, '타닌 가루': 8}),
            ('upper-wood', '상급 목재', ['wood-plus', 'wood', 'log'], {'목재+': 3, '상급 통나무': 15, '나무 진액': 8}),
            ('upper-cloth', '상급 옷감', ['cloth-plus', 'cloth'], {'옷감+': 3, '상급 양털': 15, '양털': 8}),
            ('alloy-steel', '합금강괴', ['steel', 'iron'], {'강철괴': 3, '동 광석': 15, '석탄': 8}),
        ]
        for item, output, options, stock in cases:
            with self.subTest(item=item):
                self.assertEqual(self.choose([{'item': item, 'quantity': 3, 'options': options}], stock), Action('alter', output))

    def test_upper_leather_counts_powder_for_both_grades_and_uses_no_hide_gathering(self):
        goal = {'item': 'upper-leather', 'quantity': 3, 'options': ['tannin', 'leather-plus', 'leather', 'upper-hide', 'hide']}
        stock = Counter({'타닌 가루': 5, '나뭇가지': 4})
        plan = Plan([goal], RECIPES)
        shortage, _, powder, _ = plan.gathering(stock, stock, [])
        self.assertEqual((shortage, powder), ({'나뭇가지': 1}, 7))
        self.assertEqual(self.choose([goal], stock), Action('gather', '나뭇가지', 5))
        stock['나뭇가지'] = 5
        self.assertEqual(self.choose([goal], stock), Action('decompose', '타닌 가루', 7))

    def test_partial_queue_waits_without_parallel_work_and_refills_before_departure(self):
        works = queue(METAL, "강철괴", False, 6) + queue(METAL, "철괴(철 광석)", True, 1)
        stock = Counter({"석탄": 4})
        self.assertEqual(self.choose([{**STEEL, "options": []}], stock, works, True), Action("wait"))
        self.assertEqual(self.choose([STEEL], stock, works, True), Action("collect", "철괴(철 광석)"))
        stock = Counter({"철 광석": 10})
        self.assertEqual(self.choose([STEEL], stock, works, True), Action("gather", "석탄"))

    def test_live_gather_ignores_partial_queues_except_output_needed_for_crafting(self):
        works = queue(METAL, "철괴(철 광석)", False, 6) + queue(METAL, "강철괴", True, 1)
        stock = Counter({"석탄": 12})

        def choose(plan):
            return plan.next(stock, stock, works, lambda *_: True, lambda _: True,
                             craftable=lambda _: True, gathering_active=True)

        self.assertEqual(choose(Plan([STEEL], RECIPES)), Action("gather", "철 광석"))
        recipes = {**RECIPES, KIT_NAME: {"kind": "craft", "inputs": {"강철괴": 3}, "per_work": 1}}
        stock["강철괴"] = 90
        self.assertEqual(choose(Plan([STEEL, {**KIT, "quantity": 1}], recipes)), Action("collect", "강철괴"))

    def test_dry_queue_without_refill_does_not_interrupt_an_unfinished_gather(self):
        works = queue(METAL, "강철괴", True, 1)
        steel = {**STEEL, "quantity": 3}
        plan = Plan([steel, WOOD], RECIPES)
        empty = Counter()
        action = plan.next(empty, empty, works, lambda *_: True, lambda _: True, gathering_active=True)
        self.assertEqual(action.kind, "gather")

    def test_optimized_logs_route_through_colhen_and_report_the_goal_chain(self):
        goal = {**WOOD, "quantity": 9, "gatherModes": {"log": "optimal"}}
        plan = Plan([goal], RECIPES)
        stock = Counter({"나무 진액": 12})
        args = stock, stock, [], lambda *_: False, lambda _: True
        waypoint = plan.next(*args)
        self.assertEqual(waypoint, Action("gather", "상급 통나무+", 1, "통나무", "via"))
        action = plan.next(*args, at_colhen=True)
        self.assertEqual(action, Action("gather", "통나무", byproduct="통나무", route="colhen"))
        self.assertEqual(plan.task_path(action, stock, stock, []),
                         ["목재+ (9개) 가공", "목재 (9개) 가공", "통나무 (30개) 채집 중"])

    def test_sap_can_be_gathered_directly_or_with_useful_logs(self):
        stock = Counter({"통나무": 9})
        self.assertEqual(self.choose([WOOD], stock), Action("gather", "나무 진액"))
        optimal = {**WOOD, "gatherModes": {"sap": "optimal"}}
        self.assertEqual(self.choose([optimal], stock), Action("gather", "통나무", 10, "나무 진액"))
        stock["목재"] = 3
        stock["통나무"] = 0
        self.assertEqual(self.choose([optimal], stock), Action("gather", "통나무", 10, "나무 진액"))

    def test_tannin_uses_branches_and_reserves_campfire_stock(self):
        stock = Counter({"가죽": 3, "나뭇가지": 20, "상급 통나무+": 16, "돌멩이": 40})
        self.assertEqual(self.choose([LEATHER], Counter({"나뭇가지": 2})), Action("gather", "나뭇가지", 3))
        plan = Plan([LEATHER, KIT], {**RECIPES, KIT_NAME: KIT_RECIPE})

        def choose():
            return plan.next(stock, stock, [], lambda *_: True, lambda _: True)

        self.assertEqual(choose(), Action("gather", "나뭇가지", 23))
        stock["나뭇가지"] = 23
        self.assertEqual(choose(), Action("decompose", "타닌 가루", 4))
        stock["타닌 가루"] = 4
        self.assertEqual(choose(), Action("alter", "가죽+"))

    def test_held_hide_can_be_processed_and_never_gathered(self):
        self.assertEqual(self.choose([LEATHER], {"생가죽": 10, "타닌 가루": 4}), Action("alter", "가죽"))
        self.assertEqual(self.choose([LEATHER], {"타닌 가루": 4}), Action("stalled"))
        optimal = {**LEATHER, "gatherModes": {"tannin": "optimal"}}
        self.assertEqual(self.choose([optimal], {}), Action("gather", "상급 통나무+", byproduct="나뭇가지"))

    def test_progress_weighs_goals_equally_and_caps_each_at_completion(self):
        plan = Plan([STEEL, CLOTH], RECIPES)
        self.assertEqual(plan.progress(Counter({"강철괴": 120, "옷감+": 36})), 75)
        self.assertEqual(plan.progress(Counter({"강철괴": 120, "옷감+": 71})), 99)
        self.assertEqual(plan.progress(Counter({"강철괴": 120, "옷감+": 72})), 100)

    def choose(self, goals, stock, works=(), filling=False):
        stock = Counter(stock)
        return Plan(goals, RECIPES).next(stock, stock, works, lambda name, received: True, lambda name: True, filling)

    def test_longest_needed_work_goes_first_then_iron(self):
        self.assertEqual(self.choose([STEEL], {"철괴": 3, "석탄": 4, "철 광석": 60}, filling=True),
                         Action("alter", "강철괴"))
        self.assertEqual(self.choose([STEEL], {"철 광석": 60}, queue(METAL, "강철괴", False, 1), True),
                         Action("alter", "철괴(철 광석)"))

    def test_fill_seven_slots_with_steel_then_iron_before_gathering(self):
        stock = Counter({"철괴": 9, "석탄": 12, "철 광석": 40})
        works = []
        names = []
        for _ in range(7):
            action = self.choose([STEEL], stock, works, True)
            self.assertEqual(action.kind, "alter")
            names.append(action.name)
            recipe = RECIPES["철괴" if action.name == "철괴(철 광석)" else action.name]
            stock.subtract(recipe["inputs"])
            works.extend(queue(METAL, action.name, False, 1))
        self.assertEqual(names, ["강철괴"] * 3 + ["철괴(철 광석)"] * 4)
        self.assertEqual(self.choose([STEEL], stock, works, True).kind, "gather")

    def test_any_dry_facility_can_interrupt_even_when_another_is_full_and_running(self):
        works = queue(METAL, "강철괴", False) + queue(TEXTILE, "옷감+", True)
        stock = {"옷감": 40, "양털": 68}
        self.assertEqual(self.choose([STEEL, CLOTH], stock, works), Action("collect", "옷감+"))
        self.assertEqual(self.choose([STEEL, CLOTH], stock, works[:7]), Action("alter", "옷감+"))

    def test_dry_work_that_cannot_refill_does_not_interrupt_gathering(self):
        self.assertEqual(self.choose([STEEL], {}, queue(METAL, "강철괴", True)), Action("gather", "철 광석"))
        self.assertEqual(self.choose([STEEL], {}, queue(METAL, "강철괴", False)), Action("gather", "철 광석"))

    def test_banked_and_queued_materials_prevent_unnecessary_gathering(self):
        goal = {**STEEL, "quantity": 9}
        self.assertEqual(self.choose([goal], {"철괴": 9, "석탄": 12}), Action("alter", "강철괴"))
        self.assertEqual(self.choose([goal], {}, queue(METAL, "강철괴", False, 3)), Action("wait"))
        self.assertEqual(self.choose([goal], {}, queue(METAL, "강철괴", True, 3)), Action("collect", "강철괴"))

    def test_crafting_waits_for_the_whole_goal_deficit(self):
        plan = Plan([KIT], {**RECIPES, KIT_NAME: KIT_RECIPE})
        stock = Counter({KIT_NAME: 1, "나뭇가지": 15, "상급 통나무+": 12, "돌멩이": 29})
        args = lambda: (stock, stock, [], lambda name, received: True, lambda name: True)
        self.assertEqual(plan.next(*args(), craftable=lambda name: True), Action("gather", "돌멩이"))
        stock["돌멩이"] = 30
        self.assertEqual(plan.next(*args(), craftable=lambda name: True), Action("craft", KIT_NAME, 3))

    def test_legacy_gear_part_option_never_gathers_but_held_parts_are_usable(self):
        name, parts = "마법 유탄 부품", "분해된 장비 부품"
        recipes = {name: {"kind": "craft", "per_work": 5, "inputs": {parts: 50}}}
        plan = Plan([{"item": "grenade-part", "quantity": 5, "options": ["gear-part"]}], recipes)
        stock = Counter({parts: 49})

        def choose():
            return plan.next(stock, stock, [], lambda *_: False, lambda _: True, craftable=lambda _: True)

        self.assertEqual(choose(), Action("stalled"))
        stock[parts] = 50
        self.assertEqual(choose(), Action("craft", name, 1))

    def test_crafting_claims_and_uses_intermediates_from_both_facilities(self):
        name = "마법 유탄 부품"
        # A fixture with processed inputs checks the general path independently of today's recipes.
        recipes = {**RECIPES, name: {"kind": "craft", "per_work": 5, "inputs": {"강철괴": 3, "옷감+": 3}}}
        plan = Plan([{"item": "grenade-part", "quantity": 5, "options": []}], recipes)
        stock = Counter({"철괴": 3, "석탄": 4, "옷감": 3, "양털": 4})

        def choose(works=()):
            return plan.next(stock, stock, works, lambda name, received: True, lambda name: True,
                             craftable=lambda name: True)

        self.assertEqual(choose(), Action("alter", "강철괴"))
        self.assertEqual(choose(queue(METAL, "강철괴", False, 1)), Action("alter", "옷감+"))
        both_done = queue(METAL, "강철괴", True, 1) + queue(TEXTILE, "옷감+", True, 1)
        self.assertEqual(choose(both_done), Action("collect", "강철괴"))
        stock["강철괴"] = 3
        self.assertEqual(choose(both_done[1:]), Action("collect", "옷감+"))
        stock["옷감+"] = 3
        self.assertEqual(choose(), Action("craft", name, 1))

    def test_stones_gather_only_scenario_materials_and_raise_the_reserve_tier(self):
        kit = {**KIT, "gatherModes": {"stone": "optimal"}}
        steel = {**STEEL, "quantity": 9}
        plan = Plan([kit, steel], {**RECIPES, KIT_NAME: KIT_RECIPE})
        stock = Counter({"상급 통나무+": 16, "나뭇가지": 20, "석탄": 12, "철 광석": 29})

        def choose():
            return plan.next(stock, stock, [], lambda name, received: False, lambda name: True)

        self.assertEqual(choose(), Action("gather", "철 광석", 30, "돌멩이"))
        stock.update({"철 광석": 1})
        self.assertEqual(choose(), Action("gather", "철 광석", 60, "돌멩이"))
        stock.update({"철 광석": 30, "석탄": 12})
        self.assertEqual(choose(), Action("gather", "철 광석", 90, "돌멩이"))
        solo = Plan([kit], {**RECIPES, KIT_NAME: KIT_RECIPE})
        self.assertEqual(solo.next(stock, stock, [], lambda name, received: False, lambda name: True),
                         Action("stalled", "돌멩이"))

    def test_branches_use_needed_logs_first_then_excess_or_colhen(self):
        stock = Counter({"상급 통나무+": 12, "돌멩이": 40})

        def choose(mode, at_colhen=False):
            plan = Plan([{**KIT, "gatherModes": {"branch": mode}}], {**RECIPES, KIT_NAME: KIT_RECIPE})
            return plan.next(stock, stock, [], lambda name, received: False, lambda name: True, at_colhen=at_colhen)

        self.assertEqual(choose("optimal"), Action("gather", "상급 통나무+", 16, "나뭇가지"))
        self.assertEqual(choose("fast"), Action("gather", "상급 통나무+", 16, "나뭇가지"))
        stock["상급 통나무+"] = 16
        self.assertEqual(choose("optimal"), Action("gather", "상급 통나무+", 32, "나뭇가지"))
        self.assertEqual(choose("fast"), Action("gather", "상급 통나무+", 17, "나뭇가지", "via"))
        self.assertEqual(choose("fast", at_colhen=True), Action("gather", "통나무", byproduct="나뭇가지", route="colhen"))
        self.assertEqual(choose("direct"), Action("gather", "나뭇가지"))


class FakeConnector:
    WING = "정령의 날개"

    class MMError(Exception):
        pass

    def __init__(self):
        self.stock = Counter({"강철괴": 183, "철괴": 3, "석탄": 4})
        self.paid = 0
        self.works = []
        self.commands = []

    def _who(self):
        return 1000, "test"

    def payload_list(self, data):
        return data if isinstance(data, list) else None

    def call(self, command, body=None, **options):
        if command == "get_activity":
            return {}
        if command == "get_currencies":
            return [{"DisplayName": self.WING, "Amount": 50 - self.paid * 5}]
        if command == "get_items":
            return [{"DisplayName": name, "Count": count, "Location": "account_storage"} for name, count in self.stock.items()]
        if command == "get_altering_works":
            return self.works
        if command == "get_alterable_items":
            return [{"DisplayName": body, "Alterable": True}]
        self.commands.append(command)
        if command == "execute_altering":
            self.paid += 1
            self.works = queue(METAL, body["displayName"], True, 1)
            self.stock.subtract(RECIPES[body["displayName"]]["inputs"])
            return {"result": "started"}
        if command == "complete_altering_work":
            self.works.clear()
            self.stock[body["displayName"]] += 3
            return {"rewards": []}
        raise AssertionError(command)


class Running(unittest.TestCase):
    def test_graceful_stop_leaves_current_gather_running_and_starts_no_new_work(self):
        started, release, stop = Event(), Event(), Event()

        class GatheringConnector(FakeConnector):
            def call(self, command, body=None, **options):
                if command == "get_gatherable_items":
                    return [{"DisplayName": body, "ToolOk": True}]
                if command == "execute_gathering":
                    self.commands.append(command)
                    self.paid += 1
                    started.set()
                    if not release.wait(2):
                        raise AssertionError("test did not complete gathering")
                    return {"result": "completed", "gained": 100}
                return super().call(command, body, **options)

        api = GatheringConnector()
        api.stock.clear()
        runner = Runner(api, Plan([STEEL], RECIPES), 10, stop, Event(), lambda *a, **k: None)
        with patch("scenario_runner.POLL", .005), ThreadPoolExecutor(max_workers=1) as executor:
            finished = executor.submit(runner.run)
            self.assertTrue(started.wait(1))
            stop.set()
            try:
                self.assertFalse(finished.done())
                self.assertIsNone(runner.interrupt())
                self.assertEqual(api.commands, ["execute_gathering"])
            finally:
                release.set()
            self.assertEqual(finished.result(timeout=1), "시나리오를 중지했습니다.")
        self.assertEqual(api.commands, ["execute_gathering"])
        self.assertEqual(api.paid, 1)

    def test_force_stop_interrupts_a_blocking_craft_via_the_connector(self):
        started, interrupted = Event(), Event()

        class CraftingConnector(FakeConnector):
            def call(self, command, body=None, **options):
                if command == "get_craftable_items":
                    return [{"DisplayName": body, "Craftable": True}]
                if command == "get_inventory":
                    return {"CurrentInventoryWeight": 5, "MaxInventoryWeight": 100}
                if command == "execute_crafting":
                    self.commands.append(command)
                    self.paid += 1
                    started.set()
                    if not interrupted.wait(2):
                        raise AssertionError("craft was not interrupted")
                    return {"error": "canceled"}
                if command == "stop_action":
                    self.commands.append(command)
                    interrupted.set()
                    return {"message": "Stopped"}
                return super().call(command, body, **options)

        api = CraftingConnector()
        api.stock.update(Counter({name: amount * 4 for name, amount in KIT_INPUTS.items()}))
        runner = Runner(api, Plan([KIT], {**RECIPES, KIT_NAME: KIT_RECIPE}), 10, Event(), Event(), lambda *a, **k: None)
        with ThreadPoolExecutor(max_workers=1) as executor:
            finished = executor.submit(runner.run)
            self.assertTrue(started.wait(1))
            runner.stop.set()
            self.assertFalse(finished.done())
            runner.force_stop()
            self.assertEqual(finished.result(timeout=1), "시나리오를 중지했습니다.")
        self.assertEqual(api.commands, ["execute_crafting", "stop_action"])
        self.assertEqual(api.paid, 1)

    def test_manual_tannin_notification_resumes_when_real_powder_appears(self):
        class LeatherConnector(FakeConnector):
            def call(self, command, body=None, **options):
                if command == "execute_altering":
                    name = body["displayName"]
                    self.paid += 1
                    self.commands.append(name)
                    self.works = queue("가죽 가공 시설", name, True, 1)
                    self.stock.subtract(ALTER_RECIPES[name]["inputs"])
                    return {"result": "started"}
                return super().call(command, body, **options)

        connector = LeatherConnector()
        connector.stock.update({"가죽": 3, "나뭇가지": 3})
        messages = []

        def emit(state, text, **data):
            if state == "manual":
                messages.append(text)
                connector.stock["타닌 가루"] = 4

        runner = Runner(connector, Plan([LEATHER], RECIPES), 5, Event(), Event(), emit)
        with patch("scenario_runner.POLL", 0):
            self.assertEqual(runner.run(), "비축 목표를 달성했습니다.")
        self.assertEqual(messages, ["타닌 가루가 4개 부족합니다. 나뭇가지를 직접 분해해 주세요."])
        self.assertEqual(connector.commands, ["가죽+", "complete_altering_work"])

    def test_fast_gathering_checks_waypoint_gain_and_colhen_before_chopping(self):
        class LumberConnector(FakeConnector):
            town = "콜헨"

            def call(self, command, body=None, **options):
                if command == "get_gatherable_items":
                    return [{"DisplayName": body, "ToolOk": True}]
                if command == "get_current_environment":
                    return {"GameSpaceDisplayName": self.town}
                if command == "execute_gathering":
                    name = body["displayName"]
                    self.commands.append(name)
                    self.stock[name] += 1
                    self.paid += 1
                    return {"result": "completed", "gained": 1}
                return super().call(command, body, **options)

        connector = LumberConnector()
        connector.stock.update({"상급 통나무+": 16, "돌멩이": 40})
        goal = {**KIT, "gatherModes": {"branch": "fast"}}
        plan = Plan([goal], {**RECIPES, KIT_NAME: KIT_RECIPE})
        runner = Runner(connector, plan, 15, Event(), Event(), lambda *args, **data: None)
        waypoint = runner.choose()
        self.assertEqual(waypoint.route, "via")
        self.assertFalse(runner.gather_done(waypoint, runner.snapshot()))
        with ThreadPoolExecutor(max_workers=1) as executor:
            connector.town = "던바튼"
            with self.assertRaisesRegex(End, "콜헨 도착"):
                runner.gather(executor, waypoint)
            connector.town = "콜헨"
            waypoint = runner.choose()
            runner.gather(executor, waypoint)
            self.assertTrue(runner.gather_done(waypoint, runner.snapshot()))
            log = runner.choose()
            self.assertEqual(log.name, "통나무")
            self.assertFalse(runner.gather_done(log, runner.snapshot()))
            runner.gather(executor, log)
        connector.stock["나뭇가지"] = 20
        self.assertTrue(runner.gather_done(log, runner.snapshot()))
        self.assertEqual(connector.commands, ["상급 통나무+", "상급 통나무+", "통나무"])

    def test_craft_uses_live_recipe_and_chunks_only_when_the_facility_requires_it(self):
        class CraftConnector(FakeConnector):
            rows = FakeConnector.payload_list

            def call(self, command, body=None, **options):
                if command == "get_craftable_items":
                    return [{"DisplayName": KIT_NAME, "Craftable": True, "ProducedPerCraft": 1,
                             "Ingredients": [{"DisplayName": n, "Required": q, "Owned": 0} for n, q in KIT_INPUTS.items()]}]
                if command == "get_inventory":
                    return {"CurrentInventoryWeight": 50, "MaxInventoryWeight": 1000}
                if command == "execute_crafting":
                    count = body["craftCount"]
                    self.commands.append((body["displayName"], count))
                    if count > 2:
                        return {"error": "invalid_count", "maxCount": 2}
                    self.paid += 1
                    self.stock.subtract({n: q * count for n, q in KIT_INPUTS.items()})
                    self.stock[KIT_NAME] += count
                    return {"result": "completed", "craftCount": count}
                return super().call(command, body, **options)

        connector = CraftConnector()
        connector.stock.update({n: q * 4 for n, q in KIT_INPUTS.items()})
        plan = make_plan(connector, [KIT], RECIPES)
        runner = Runner(connector, plan, 10, Event(), Event(), lambda *args, **data: None)
        self.assertEqual(runner.run(), "비축 목표를 달성했습니다.")
        self.assertEqual(connector.commands, [(KIT_NAME, 4), (KIT_NAME, 2), (KIT_NAME, 2)])
        self.assertEqual(connector.paid, 2)

    def test_budget_rejects_more_than_ten_thousand_wings(self):
        self.assertEqual(validate_budget(10_000), 10_000)
        with self.assertRaisesRegex(End, "날개 한도"):
            validate_budget(10_005)

    def test_small_target_registers_once_then_collects_without_more_wings(self):
        connector = FakeConnector()
        progress = []

        def emit(state, text, **data):
            if state == "progress":
                progress.append(data["percent"])

        runner = Runner(connector, Plan([{**STEEL, "quantity": 186}], RECIPES), 5, Event(), Event(), emit)
        self.assertEqual(runner.run(), "비축 목표를 달성했습니다.")
        self.assertEqual(connector.commands, ["execute_altering", "complete_altering_work"])
        self.assertEqual(progress, [98, 100])
        self.assertEqual(runner.initial_wings, 50)
        self.assertEqual(runner.wings(), 45)

    def test_zero_budget_sends_no_paid_call(self):
        connector = FakeConnector()
        runner = Runner(connector, Plan([{**STEEL, "quantity": 186}], RECIPES), 0, Event(), Event(), lambda *a, **data: None)
        with self.assertRaisesRegex(End, "날개 한도"):
            runner.run()
        self.assertEqual(connector.commands, [])

    def test_live_gather_is_interrupted_only_after_a_facility_can_be_serviced(self):
        done_gathering, stop = Event(), Event()

        class QueueConnector(FakeConnector):
            reading_during_gather = 0
            gathering = False

            def call(self, command, body=None, **options):
                if command == "get_gatherable_items":
                    return [{"DisplayName": body, "ToolOk": True}]
                if command == "get_altering_works":
                    self.reading_during_gather += int(self.gathering)
                    return queue(METAL, "강철괴", False) + queue(TEXTILE, "옷감+", self.reading_during_gather >= 3)
                if command == "execute_gathering":
                    self.commands.append(command)
                    self.gathering = True
                    self.paid += 1
                    if not done_gathering.wait(2):
                        raise AssertionError("Gathering was not interrupted")
                    raise self.MMError("execute_gathering -> exit 3 (canceled)")
                if command == "stop_action":
                    self.commands.append(command)
                    done_gathering.set()
                    return {"message": "Stopped"}
                if command == "complete_altering_work":
                    self.commands.append((command, body["displayName"]))
                    stop.set()
                    return {"rewards": []}
                return super().call(command, body, **options)

        connector = QueueConnector()
        connector.stock.update({"옷감": 42, "양털": 56})
        runner = Runner(connector, Plan([{**STEEL, "quantity": 300}, CLOTH], RECIPES), 5, stop, Event(), lambda *a, **data: None)
        with patch("scenario_runner.POLL", .01):
            runner.run()
        self.assertGreaterEqual(connector.reading_during_gather, 3)
        self.assertEqual(connector.commands, ["execute_gathering", "stop_action", ("complete_altering_work", "옷감+")])

    def test_dialogue_pause_resumes_on_free_activity_reads(self):
        connector = FakeConnector()
        events = []
        runner = Runner(connector, Plan([STEEL], RECIPES), 0, Event(), Event(),
                        lambda state, text, **fields: events.append((state, fields)))
        with patch("scenario_runner.POLL", .001), patch.object(runner, "activity", side_effect=[
            {"dialogue": {"IsWaitingForSelection": True}}, {"dialogue": {"IsWaitingForSelection": False}},
        ]):
            runner.pause("dialogue", observable=True)
        self.assertEqual(events, [("blocked", {"kind": "dialogue", "manual": False}), ("running", {})])


if __name__ == "__main__":
    unittest.main()
