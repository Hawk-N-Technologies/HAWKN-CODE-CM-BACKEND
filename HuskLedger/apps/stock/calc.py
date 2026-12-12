"""
All stock maths, with no Django imports so it is easy to test.

Three areas (P8):
  YARD     Yard Husk Stock         In = purchases (YARD IN)            Out = YARD OUT
  MILL     New Milling Husk Stock  In = Thick + Thin produced          Out = one total (MILL OUT)
  LOADING  Husk Loading Area       In = Yard Out + New Milling Out     Out = consumption (LOADING OUT)
                                   (filled automatically, never typed)

An amount is {"bags": int, "kg": Decimal}. Closing = opening + in - out, day by day.
Nothing is copied between areas: Loading In is the sum of the Out entries, so it
always adds up and can never clash with or overwrite another record.
"""
from datetime import date, timedelta
from decimal import Decimal

ZERO = Decimal("0")
ONE_DAY = timedelta(days=1)
CENT = Decimal("0.01")

AREAS = ["YARD", "MILL", "LOADING"]
AREA_LABELS = {"YARD": "Yard Husk Stock", "MILL": "New Milling Husk Stock", "LOADING": "Husk Loading Area"}
AREA_SHORT = {"YARD": "Yard Husk", "MILL": "New Milling Husk", "LOADING": "Husk Loading Area"}

# Out of New Milling. MILL_THICK/MILL_THIN OUT are entries saved before P8 (no longer accepted).
MILL_OUT = (("MILL", "OUT"), ("MILL_THICK", "OUT"), ("MILL_THIN", "OUT"))

# Each column of an area's table = the (location, kind) entries it adds up
PARTS = {
    "YARD": {"in": (("YARD", "IN"),), "out": (("YARD", "OUT"),)},
    "MILL": {"thick": (("MILL_THICK", "IN"),), "thin": (("MILL_THIN", "IN"),), "out": MILL_OUT},
    # manual_in = Loading In entries saved before P8 (no longer accepted)
    "LOADING": {"from_yard": (("YARD", "OUT"),), "from_mill": MILL_OUT, "manual_in": (("LOADING", "IN"),), "out": (("LOADING", "OUT"),)},
}
IN_PARTS = {"YARD": ("in",), "MILL": ("thick", "thin"), "LOADING": ("from_yard", "from_mill", "manual_in")}


def mill_kg(bags: int, loose_qtl: Decimal, bag_qtl: Decimal) -> Decimal:
    """Milling sheets: qtl = bags x bag weight (qtl) + loose qtl; 1 qtl = 100 kg."""
    return ((Decimal(bags) * bag_qtl + loose_qtl) * 100).quantize(CENT)


def qtl_to_kg(qtl) -> Decimal:
    """Exact: 10.8 qtl -> 1080.00 kg (decimal maths, never floating point)."""
    return (Decimal(str(qtl)) * 100).quantize(CENT)


def amount(bags=0, kg=ZERO) -> dict:
    return {"bags": int(bags), "kg": Decimal(kg).quantize(CENT)}


def _sum(totals: dict, keys) -> tuple:
    """totals: {(location, kind): (bags, kg)} -> (bags, kg) added up over keys."""
    bags, kg = 0, ZERO
    for key in keys:
        b, k = totals.get(key, (0, ZERO))
        bags, kg = bags + b, kg + k
    return bags, kg


def _net(area: str, totals: dict) -> tuple:
    parts = PARTS[area]
    in_b, in_kg = _sum(totals, [k for p in IN_PARTS[area] for k in parts[p]])
    out_b, out_kg = _sum(totals, parts["out"])
    return in_b - out_b, in_kg - out_kg


def _by_day(moves: dict) -> dict:
    """{(day, location, kind): v} -> {day: {(location, kind): v}}"""
    out = {}
    for (day, loc, kind), v in moves.items():
        out.setdefault(day, {})[(loc, kind)] = v
    return out


def area_days(area: str, start: date, end: date, before: dict, moves: dict) -> list:
    """
    before: {(location, kind): (bags, kg)}       totals of all entries before `start`
    moves:  {(day, location, kind): (bags, kg)}   totals per day for start..end
    returns one row per day: {date, opening, <each part>, in, out, closing}
    """
    parts = PARTS[area]
    per_day = _by_day(moves)
    bags, kg = _net(area, before)
    rows, day = [], start
    while day <= end:
        today = per_day.get(day, {})
        row = {"date": day, "opening": amount(bags, kg)}
        for name, keys in parts.items():
            row[name] = amount(*_sum(today, keys))
        row["in"] = amount(*_sum(today, [k for p in IN_PARTS[area] for k in parts[p]]))
        net_b, net_kg = _net(area, today)
        bags, kg = bags + net_b, kg + net_kg
        row["closing"] = amount(bags, kg)
        rows.append(row)
        day += ONE_DAY
    return rows


def area_net_by_day(area: str, moves: dict) -> list:
    """All-time moves {(day, location, kind): (bags, kg)} -> [(day, net_bags, net_kg)] sorted by day."""
    per_day = _by_day(moves)
    return [(day, *_net(area, per_day[day])) for day in sorted(per_day)]


def first_negative_day(net_by_day):
    """net_by_day: [(day, net_bags, net_kg), ...] sorted by day. First day the running stock is below zero."""
    bags, kg = 0, ZERO
    for day, net_bags, net_kg in net_by_day:
        bags, kg = bags + net_bags, kg + net_kg
        if bags < 0 or kg < 0:
            return day
    return None


def combine(closings: list) -> dict:
    """Closing amounts of several areas on one day -> their sum (Report: combined stock)."""
    return amount(sum(c["bags"] for c in closings), sum((c["kg"] for c in closings), ZERO))
