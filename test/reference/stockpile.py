"""Stockpile planning from inventory and the connector's per-facility queues."""
from collections import Counter
from dataclasses import dataclass, replace
from fractions import Fraction

QUEUE_LIMIT = 7

PRODUCTS = {
    "steel": ("강철괴", {"coal": "석탄", "iron": "철괴", "iron-ore": "철 광석"}),
    "cloth": ("옷감+", {"wool": "양털", "cloth": "옷감", "cloth-wool": "양털"}),
    "wood-plus": ("목재+", {"sap": "나무 진액", "wood": "목재", "log": "통나무"}),
    "leather-plus": ("가죽+", {"tannin": "타닌 가루", "leather": "가죽"}),
    "upper-leather": ("상급 가죽", {"tannin": "타닌 가루", "leather-plus": "가죽+", "leather": "가죽"}),
    "upper-wood": ("상급 목재", {"upper-log": "상급 통나무", "sap": "나무 진액", "wood-plus": "목재+",
                            "wood": "목재", "log": "통나무"}),
    "upper-cloth": ("상급 옷감", {"upper-wool": "상급 양털", "wool": "양털", "cloth-plus": "옷감+", "cloth": "옷감"}),
    "alloy-steel": ("합금강괴", {"copper": "동 광석", "coal": "석탄", "steel": "강철괴", "iron": "철괴", "iron-ore": "철 광석"}),
    "campfire-kit": ("전문 캠프파이어 키트", {"branch": "나뭇가지", "log-plus": "상급 통나무+", "stone": "돌멩이"}),
    "grenade-part": ("마법 유탄 부품", {"mana-herb": "마나 허브"}),
}
CRAFT_ITEMS = {"campfire-kit", "grenade-part"}
GATHER = {"coal", "copper", "iron-ore", "wool", "upper-wool", "cloth-wool", "sap", "log", "upper-log",
          "tannin", "branch", "log-plus", "stone", "mana-herb"}
# The shared catalog leaves this duration empty. Use the client recipe's base time for queue ordering.
BASE_SECONDS = {"상급 옷감": 14_400}
ALTER_RECIPES = {
    "목재": {"inputs": {"통나무": 10}, "per_work": 3, "seconds": 90, "facility": "목재 가공 시설"},
    "목재+": {"inputs": {"목재": 3, "나무 진액": 4}, "per_work": 3, "seconds": 1080, "facility": "목재 가공 시설"},
    "가죽": {"inputs": {"생가죽": 10}, "per_work": 3, "seconds": 60, "facility": "가죽 가공 시설"},
    "가죽+": {"inputs": {"가죽": 3, "타닌 가루": 4}, "per_work": 3, "seconds": 960, "facility": "가죽 가공 시설"},
}
STONE_SOURCES = {"석탄", "철 광석", "동 광석"}
BRANCH, TANNIN = "나뭇가지", "타닌 가루"
COLHEN_WAYPOINT = "상급 통나무+"
COLHEN_LOG = "통나무"


def complete(work):
    return work.get("IsCompleted") or work.get("State") == "Completed"


def batches(quantity, yield_size):
    return (max(0, quantity) + yield_size - 1) // yield_size


def compact_duration(seconds):
    for unit, size in (("d", 86_400), ("h", 3_600), ("m", 60)):
        if seconds >= size:
            return f"{seconds // size}{unit}"
    return f"{seconds}s"


@dataclass(frozen=True)
class Action:
    kind: str
    name: str = ""
    count: int = 0
    byproduct: str = ""
    route: str = ""


class Plan:
    def __init__(self, goals, recipes):
        self.goals = [{**goal, "options": [option for option in goal["options"] if option in PRODUCTS[goal["item"]][1]]}
                      for goal in goals]
        recipes = self.recipes = {**ALTER_RECIPES, **recipes}
        self.names = {r.get("work", n): n for n, r in recipes.items()}
        self.names.update({n: n for n in recipes})
        self.targets = {}
        self.products = set()
        self.crafts = set()
        self.auto = {}
        for goal in self.goals:
            name, options = PRODUCTS[goal["item"]]
            self.targets[name] = max(self.targets.get(name, 0), goal["quantity"])
            self.products.add(name)
            self.products.update(options[o] for o in goal["options"] if o not in GATHER)
            if recipes[name].get("kind") == "craft":
                self.crafts.add(name)
                self.auto[name] = self.alter_inputs(name)
                self.products.update(self.auto[name])
        self.facilities = sorted({recipes[name]["facility"] for name in self.products - self.crafts})
        self.order = self.producer_order(self.products)
        self.gather_modes = {}
        self.gather_tannin = False
        for goal in self.goals:
            _, options = PRODUCTS[goal["item"]]
            self.gather_tannin |= "tannin" in goal["options"]
            for option, mode in goal.get("gatherModes", {}).items():
                if option in ("stone", "branch", "sap", "tannin", "log") and option in goal["options"]:
                    self.gather_modes[options[option]] = mode
        source_products = set(self.targets)
        if self.gather_modes:
            for name in self.targets:
                source_products.update(self.alter_inputs(name))
        self.source_order = self.producer_order(source_products)
        self.raw_inputs = set().union(*(recipes[name]["inputs"].keys() for name in self.source_order))

    def alter_inputs(self, name):
        found = set()
        remaining = list(self.recipes[name]["inputs"])
        while remaining:
            material = remaining.pop()
            recipe = self.recipes.get(material)
            if recipe and recipe.get("facility") and material not in found:
                found.add(material)
                remaining.extend(recipe["inputs"])
        return found

    def producer_order(self, products):
        order, checking = [], set()

        def visit(name):
            if name in checking:
                raise ValueError(f"{name} 레시피의 재료 순환을 확인하세요.")
            if name in order:
                return
            checking.add(name)
            for material in sorted(self.recipes[name]["inputs"].keys() & products):
                visit(material)
            checking.remove(name)
            order.append(name)

        for name in sorted(products):
            visit(name)
        return tuple(reversed(order))

    def progress(self, stock):
        """Each distinct target has equal weight. Only stock already held counts."""
        return int(100 * sum(Fraction(min(stock[name], quantity), quantity) for name, quantity in self.targets.items())
                   / len(self.targets))

    def counts(self, works):
        result = Counter()
        for work in works:
            name = self.names.get(work.get("DisplayName"))
            if name in self.recipes and self.recipes[name].get("facility"):
                result[name] += self.recipes[name]["per_work"]
        return result

    def needs(self, stock, usable, works, *, sources=None, multiplier=1):
        pending = self.counts(works)
        enabled, scavenged = set(self.targets), set()
        for goal in self.goals:
            name, options = PRODUCTS[goal["item"]]
            if stock[name] >= self.targets[name]:
                continue
            enabled.update(self.auto.get(name, ()))
            enabled.update(options[o] for o in goal["options"] if o not in GATHER)
            scavenged.update(options[o] for o in goal["options"] if o in GATHER)
        order = self.order
        if sources is not None:
            order, enabled, scavenged = self.source_order, set(self.source_order), sources
        requirements = Counter()
        needed = Counter()
        for name in order:
            if name not in enabled:
                continue
            recipe = self.recipes[name]
            required = self.reserve(name, stock, usable, multiplier) + requirements[name]
            needed[name] = batches(required - usable[name] - pending[name], recipe["per_work"])
            for material, count in recipe["inputs"].items():
                requirements[material] += count * needed[name]
        shortage = {name: requirements[name] - usable[name] - pending[name] for name in scavenged
                    if requirements[name] > usable[name] + pending[name]}
        return needed, shortage

    def gathering(self, stock, usable, works):
        needed, shortage = self.needs(stock, usable, works)
        powder = sum(count * self.recipes[name]["inputs"].get(TANNIN, 0) for name, count in needed.items())
        missing = max(0, powder - usable[TANNIN])
        shortage.pop(TANNIN, None)
        if not missing:
            return shortage, self.gather_modes, 0, 0
        # Reserve the branches already required for the other stockpile goals.
        reserved = sum(count * self.recipes[name]["inputs"].get(BRANCH, 0) for name, count in needed.items())
        spare = max(0, usable[BRANCH] - reserved)
        modes = dict(self.gather_modes)
        estimate = batches(2 * missing, 3)
        if self.gather_tannin and spare < estimate and BRANCH not in shortage:
            modes[BRANCH] = modes.get(TANNIN, "direct")
            shortage[BRANCH] = reserved + estimate - usable[BRANCH]
        return shortage, modes, missing, spare

    def reserve(self, name, stock, usable, multiplier=1):
        locked = stock[name] - usable[name]
        return max(0, self.targets.get(name, 0) * multiplier - locked)

    def can_make(self, name, quantity, stock, usable):
        return all(usable[material] - self.reserve(material, stock, usable) >= per * quantity
                   for material, per in self.recipes[name]["inputs"].items())

    def candidates(self, facility, stock, usable, works):
        needed, _ = self.needs(stock, usable, works)
        return sorted((name for name, count in needed.items() if count and self.recipes[name].get("facility") == facility
                       and self.can_make(name, 1, stock, usable)),
                      key=lambda name: (-self.work_seconds(name), name))

    def work_seconds(self, name):
        return self.recipes[name].get("seconds") or BASE_SECONDS.get(name, 0)

    def ready_crafts(self, stock, usable, works):
        needed, _ = self.needs(stock, usable, works)
        return {name: needed[name] for name in sorted(self.crafts)
                if needed[name] and self.can_make(name, needed[name], stock, usable)}

    def next(self, stock, usable, works, alterable, gatherable, filling=False, craftable=None, at_colhen=False,
             gathering_active=False):
        if all(stock[name] >= count for name, count in self.targets.items()):
            return Action("done")
        running = False
        fallback = None
        queued = {facility: [work for work in works if work.get("FacilityName") == facility] for facility in self.facilities}
        ready = self.ready_crafts(stock, usable, works) if self.crafts else {}
        to_collect = set()
        if self.crafts or len(self.facilities) > 1:
            completed = [work for queue in queued.values() for work in queue if complete(work)]
            earned = self.counts(completed)
            if earned:
                left = [work for work in works if work not in completed]
                projected_stock, projected_usable = stock + earned, usable + earned
                projected = self.ready_crafts(projected_stock, projected_usable, left)
                unlocked = {name: projected[name] for name in projected.keys() - ready.keys()}
                for facility in self.facilities:
                    if len(queued[facility]) >= QUEUE_LIMIT or (gathering_active and any(
                            not complete(work) for work in queued[facility])):
                        continue
                    for name in self.candidates(facility, projected_stock, projected_usable, left):
                        if (not self.can_make(name, 1, stock, usable)
                                and alterable(self.recipes[name].get("work", name), True)):
                            unlocked.setdefault(name, 1)
                for name, count in unlocked.items():
                    to_collect.update(material for material, required in self.recipes[name]["inputs"].items()
                                      if earned[material] and self.recipes.get(material, {}).get("facility")
                                      != self.recipes[name].get("facility")
                                      and usable[material] - self.reserve(material, stock, usable) < required * count)

        gather_plan = None

        def planned_gather():
            nonlocal gather_plan
            if gather_plan is None:
                gather_plan = self.gather_action(stock, usable, works, gatherable, at_colhen)
            return gather_plan[0]

        for facility in self.facilities:
            queue = queued[facility]
            live = any(not complete(work) for work in queue)
            running |= live
            finished = [work for work in queue if complete(work)]
            if finished:
                earned = self.counts(finished)
                if to_collect & earned.keys():
                    return Action("collect", finished[0]["DisplayName"])
            # a full queue (7) with finished works: collect now to make room when something waits to be registered
            # there (user 2026-12-01: finished works must not stop registering) - the Node planner's same rule
            if finished and not gathering_active and len(queue) >= QUEUE_LIMIT:
                remaining = [work for work in works if work not in finished]
                for name in self.candidates(facility, stock + earned, usable + earned, remaining):
                    if alterable(self.recipes[name].get("work", name), True):
                        return Action("collect", finished[0]["DisplayName"])
            visiting = not gathering_active and (filling is True or filling == facility)
            if live and not visiting:
                continue
            if finished:
                remaining = [work for work in works if work not in finished]
                refill = [name for name in self.candidates(facility, stock + earned, usable + earned, remaining)
                          if alterable(self.recipes[name].get("work", name), True)]
                reaches_goal = any(stock[name] < count <= stock[name] + earned[name]
                                   for name, count in self.targets.items())
                completes_run = reaches_goal and all(stock[name] + earned[name] >= count
                                                     for name, count in self.targets.items())
                if not live and (refill or completes_run or (reaches_goal and not gathering_active)):
                    return Action("collect", finished[0]["DisplayName"])
                projected = stock + earned, usable + earned, remaining
                if live and self.adds_long_work(facility, refill, (stock, usable, works), projected,
                                                QUEUE_LIMIT - len(queue), len(finished), alterable):
                    if (planned_gather() or any(craftable and craftable(name) for name in ready)
                            or any(other != facility and len(queued[other]) < QUEUE_LIMIT
                                   and (filling is True or all(complete(work) for work in queued[other]))
                                   and any(alterable(self.recipes[name].get("work", name), False)
                                           for name in self.candidates(other, stock, usable, works))
                                   for other in self.facilities)):
                        return Action("collect", finished[0]["DisplayName"])
                if not live and not gathering_active and any(earned[name] and stock[name] < count
                                                              for name, count in self.targets.items()):
                    fallback = Action("collect", finished[0]["DisplayName"])
            if not gathering_active and len(queue) < QUEUE_LIMIT:
                for product in self.candidates(facility, stock, usable, works):
                    work = self.recipes[product].get("work", product)
                    if alterable(work, False):
                        return Action("alter", work)
        for name, count in ready.items():
            if craftable and craftable(name):
                return Action("craft", name, count)
        action = planned_gather()
        if action:
            return action
        _, optimized, powder, spare_branches = gather_plan
        if fallback:
            return fallback
        if powder and spare_branches >= batches(2 * powder, 3):
            return Action("decompose", TANNIN, powder)
        if running:
            return Action("wait")
        if powder:
            return Action("stalled", TANNIN, powder)
        return Action("stalled", next(iter(optimized), ""))

    def adds_long_work(self, facility, refill, current, projected, free, reclaimable, alterable):
        if not refill:
            return False
        longest = max(self.work_seconds(name) for name, recipe in self.recipes.items()
                      if name in self.products and recipe.get("facility") == facility)
        product = refill[0]
        if self.work_seconds(product) < longest:
            return False
        recipe = self.recipes[product]

        def capacity(snapshot, slots):
            stock, usable, works = snapshot
            needed = self.needs(stock, usable, works)[0][product]
            materials = min((usable[name] - self.reserve(name, stock, usable)) // count
                            for name, count in recipe["inputs"].items())
            return min(needed, materials, slots)

        before = capacity(current, free) if free and alterable(recipe.get("work", product), False) else 0
        return capacity(projected, free + reclaimable) > before

    def gather_action(self, stock, usable, works, gatherable, at_colhen):
        shortage, modes, powder, spare_branches = self.gathering(stock, usable, works)
        optimized = {material: mode for material, mode in modes.items()
                     if material in shortage and mode in ("optimal", "fast")}
        details = optimized, powder, spare_branches
        colhen_logs = modes.get(COLHEN_LOG) == "optimal"
        can_route_logs = not colhen_logs or at_colhen or gatherable(COLHEN_WAYPOINT)

        def at_best_site(action):
            if not colhen_logs or action.name != COLHEN_LOG:
                return action
            if at_colhen:
                return replace(action, route="colhen")
            return Action("gather", COLHEN_WAYPOINT, usable[COLHEN_WAYPOINT] + 1, action.byproduct or COLHEN_LOG, "via")

        routes = {}
        for material in optimized:
            if material == COLHEN_LOG:
                continue
            useful = (STONE_SOURCES & self.raw_inputs if material == "돌멩이" else
                      {name for name in self.raw_inputs if name.startswith("통나무") or " 통나무" in name})
            routes[material] = {name for name in sorted(useful)
                                if (name != COLHEN_LOG or can_route_logs) and gatherable(name)}
            action = self.byproduct_action(material, routes[material], stock, usable, works, allow_excess=False)
            if action:
                return at_best_site(action), *details
        for material in sorted(shortage.keys() - optimized.keys(), key=lambda name: (usable[name] > 0, -shortage[name], name)):
            if gatherable(material):
                limit = usable[material] + shortage[material] if material == BRANCH and powder else 0
                return Action("gather", material, limit), *details
        for material, mode in optimized.items():
            if mode == "fast" or material == COLHEN_LOG:
                if at_colhen and gatherable(COLHEN_LOG):
                    return Action("gather", COLHEN_LOG, byproduct=material, route="colhen"), *details
                if gatherable(COLHEN_WAYPOINT) and gatherable(COLHEN_LOG):
                    return Action("gather", COLHEN_WAYPOINT, usable[COLHEN_WAYPOINT] + 1, material, "via"), *details
                continue
            action = self.byproduct_action(material, routes[material], stock, usable, works, allow_excess=True)
            if action:
                return at_best_site(action), *details
            if material == BRANCH and powder and not routes[material] and gatherable(COLHEN_WAYPOINT):
                return Action("gather", COLHEN_WAYPOINT, byproduct=BRANCH), *details
        return None, *details

    def byproduct_action(self, material, sources, stock, usable, works, *, allow_excess):
        if not sources:
            return None

        def shortage_at(multiplier):
            return self.needs(stock, usable, works, sources=sources, multiplier=multiplier)[1]

        shortage = shortage_at(1)
        if allow_excess and not shortage:
            low, high = 1, 2
            while not shortage_at(high):
                low, high = high, high * 2
            while high - low > 1:
                middle = (high + low) // 2
                if shortage_at(middle):
                    high = middle
                else:
                    low = middle
            shortage = shortage_at(high)
        if shortage:
            source = min(shortage, key=lambda name: (usable[name] > 0, -shortage[name], name))
            return Action("gather", source, usable[source] + shortage[source], material)
        return None

    def task_path(self, action, stock, usable, works):
        wait_label = "가공 완료 대기 중"
        if action.kind == "wait":
            unfinished = [work for work in works if not complete(work) and work.get("FacilityName") in self.facilities]
            shown = next((work for work in unfinished if self.names.get(work.get("DisplayName")) in self.products), None)
            if unfinished:
                facility = (shown or unfinished[0])["FacilityName"]
                times = [work.get("RemainingSeconds") for work in unfinished if work["FacilityName"] == facility]
                if all(type(seconds) is int and seconds >= 0 for seconds in times):
                    wait_label += f" ({compact_duration(sum(times))})"
            if not shown:
                return [wait_label]
            action = Action("wait", shown["DisplayName"])
        needed, _ = self.needs(stock, usable, works)
        shortage, _, powder, _ = self.gathering(stock, usable, works)
        outputs = self.counts(work for work in works if complete(work))
        material = action.byproduct or self.names.get(action.name, action.name)
        terminal = {"alter": "가공 등록 중", "collect": "수령 중", "gather": "채집 중", "craft": "제작 중",
                    "wait": wait_label, "decompose": "확보 대기 중"}[action.kind]

        def step(name, amount, label):
            return f"{name} ({amount:,}개) {label}" if amount else f"{name} {label}"

        def trace(name):
            if name == material:
                return [name]
            if name == TANNIN and material == BRANCH and powder and self.gather_tannin:
                return [name, material]
            if name in self.products and (action.kind != "gather" or needed[name]):
                for ingredient in self.recipes[name]["inputs"]:
                    path = trace(ingredient)
                    if path:
                        return [name, *path]
            return []

        path = next((chain for name, target in self.targets.items() if stock[name] < target
                     if (chain := trace(name))), [])
        labels = []
        for name in path[:-1]:
            goal = max(0, self.targets.get(name, 0) - stock[name])
            recipe = self.recipes.get(name)
            amount = goal or (needed[name] * recipe["per_work"] + outputs[name] if recipe else powder)
            kind = "제작" if name in self.crafts else "가공" if recipe else "확보"
            labels.append(step(name, amount, kind))

        quantity = 0
        if action.kind == "gather":
            quantity = max(0, action.count - usable[action.name]) if action.count else shortage.get(action.name, 0)
            if material != action.name:
                labels.append(step(material, shortage.get(material, 0), "확보"))
            if action.route == "via":
                terminal = "채집 · 콜헨 이동 중"
        elif action.kind == "collect":
            facility = self.recipes.get(material, {}).get("facility")
            quantity = self.counts(work for work in works if complete(work) and work.get("FacilityName") == facility)[material]
        elif action.kind == "wait":
            quantity = self.counts(work for work in works if not complete(work))[material]
        elif action.kind == "decompose":
            quantity = action.count
        else:
            quantity = (action.count or 1) * self.recipes[material]["per_work"]
        return [*labels, step(action.name, quantity, terminal)]
