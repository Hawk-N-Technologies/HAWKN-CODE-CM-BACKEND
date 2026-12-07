"""
All stock maths, with no Django imports so it is easy to test.

An amount is {"bags": int, "kg": Decimal}. Closing = opening + in - out, day by day.
"""
from datetime import date, timedelta
from decimal import Decimal

ZERO = Decimal("0")
ONE_DAY = timedelta(days=1)
CENT = Decimal("0.01")


def mill_kg(bags: int, loose_qtl: Decimal, bag_qtl: Decimal) -> Decimal:
    """Milling sheets: qtl = bags x bag weight (qtl) + loose qtl; 1 qtl = 100 kg."""
    return ((Decimal(bags) * bag_qtl + loose_qtl) * 100).quantize(CENT)


def amount(bags=0, kg=ZERO) -> dict:
    return {"bags": int(bags), "kg": Decimal(kg).quantize(CENT)}


def run_days(locations, start: date, end: date, opening: dict, moves: dict) -> dict:
    """
    opening: {location: (bags, kg)} = net stock before `start`
    moves:   {(day, location, "IN"|"OUT"): (bags, kg)} for start..end
    returns  {location: [{date, opening, in, out, closing}, ...]} one row per day
    """
    result = {}
    for loc in locations:
        bags, kg = opening.get(loc, (0, ZERO))
        rows, day = [], start
        while day <= end:
            in_b, in_kg = moves.get((day, loc, "IN"), (0, ZERO))
            out_b, out_kg = moves.get((day, loc, "OUT"), (0, ZERO))
            row = {"date": day, "opening": amount(bags, kg), "in": amount(in_b, in_kg), "out": amount(out_b, out_kg)}
            bags, kg = bags + in_b - out_b, kg + in_kg - out_kg
            row["closing"] = amount(bags, kg)
            rows.append(row)
            day += ONE_DAY
        result[loc] = rows
    return result


def first_negative_day(net_by_day):
    """net_by_day: [(day, net_bags, net_kg), ...] sorted by day. First day the running stock is below zero."""
    bags, kg = 0, ZERO
    for day, net_bags, net_kg in net_by_day:
        bags, kg = bags + net_bags, kg + net_kg
        if bags < 0 or kg < 0:
            return day
    return None
