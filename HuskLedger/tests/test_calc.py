"""Pure stock maths: no database needed (plain unittest, also run by manage.py test)."""
import unittest
from datetime import date
from decimal import Decimal as D

from apps.stock import calc

D1, D2, D3 = date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 3)


class ConversionTests(unittest.TestCase):
    def test_mill_kg_matches_milling_sheet(self):
        # Dec 1, batch B 2238: thick 22 bags + 0.13 = 7.83 qtl, thin 8 bags + 0.26 = 3.06 qtl
        self.assertEqual(calc.mill_kg(22, D("0.13"), D("0.35")), D("783.00"))
        self.assertEqual(calc.mill_kg(8, D("0.26"), D("0.35")), D("306.00"))

    def test_qtl_to_kg_is_exact(self):
        self.assertEqual(calc.qtl_to_kg("10.8"), D("1080.00"))  # 10.8 * 100 in floats = 1080.0000000000002
        self.assertEqual(calc.qtl_to_kg(D("0.07")), D("7.00"))
        self.assertEqual(calc.qtl_to_kg("52.15"), D("5215.00"))
        self.assertEqual(calc.qtl_to_kg("0.0001"), D("0.01"))


class AreaDaysTests(unittest.TestCase):
    """The client's example: Yard Out 145 bags / 5000 kg + New Milling Out 5 bags / 215 kg."""

    def setUp(self):
        self.moves = {
            (D1, "YARD", "IN"): (200, D("7000")),           # truck purchase
            (D1, "MILL_THICK", "IN"): (22, D("783")),       # production
            (D1, "MILL_THIN", "IN"): (8, D("306")),
            (D2, "YARD", "OUT"): (145, D("5000")),          # -> Husk Loading Area
            (D2, "MILL", "OUT"): (5, D("215")),             # -> Husk Loading Area
            (D3, "LOADING", "OUT"): (100, D("3000")),       # consumption
        }

    def rows(self, area, start=D1, end=D3, before=None):
        return calc.area_days(area, start, end, before or {}, self.moves)

    def test_loading_in_is_yard_out_plus_milling_out(self):
        d2 = self.rows("LOADING")[1]
        self.assertEqual(d2["from_yard"], {"bags": 145, "kg": D("5000.00")})
        self.assertEqual(d2["from_mill"], {"bags": 5, "kg": D("215.00")})
        self.assertEqual(d2["in"], {"bags": 150, "kg": D("5215.00")})
        self.assertEqual(d2["closing"], {"bags": 150, "kg": D("5215.00")})
        d3 = self.rows("LOADING")[2]
        self.assertEqual(d3["out"], {"bags": 100, "kg": D("3000.00")})
        self.assertEqual(d3["closing"], {"bags": 50, "kg": D("2215.00")})

    def test_yard(self):
        r = self.rows("YARD")
        self.assertEqual(r[0]["in"], {"bags": 200, "kg": D("7000.00")})
        self.assertEqual(r[1]["out"], {"bags": 145, "kg": D("5000.00")})
        self.assertEqual(r[1]["closing"], {"bags": 55, "kg": D("2000.00")})
        self.assertEqual(r[2]["opening"], r[1]["closing"])  # quiet day carries forward

    def test_milling_thick_and_thin_together_one_total_out(self):
        r = self.rows("MILL")
        self.assertEqual(r[0]["thick"], {"bags": 22, "kg": D("783.00")})
        self.assertEqual(r[0]["thin"], {"bags": 8, "kg": D("306.00")})
        self.assertEqual(r[0]["in"], {"bags": 30, "kg": D("1089.00")})  # total produced
        self.assertEqual(r[1]["out"], {"bags": 5, "kg": D("215.00")})
        self.assertEqual(r[1]["closing"], {"bags": 25, "kg": D("874.00")})

    def test_opening_from_entries_before_the_range(self):
        before = {("YARD", "IN"): (200, D("7000")), ("YARD", "OUT"): (145, D("5000"))}
        moves = {(D3, "LOADING", "OUT"): (100, D("3000"))}
        r = calc.area_days("YARD", D3, D3, before, moves)
        self.assertEqual(r[0]["opening"], {"bags": 55, "kg": D("2000.00")})
        r = calc.area_days("LOADING", D3, D3, before, moves)
        self.assertEqual(r[0]["opening"], {"bags": 145, "kg": D("5000.00")}, "Yard Out before the range counts as Loading In")
        self.assertEqual(r[0]["closing"], {"bags": 45, "kg": D("2000.00")})

    def test_entries_saved_before_p8_still_count(self):
        moves = {
            (D1, "MILL_THICK", "IN"): (10, D("350")),
            (D2, "MILL_THICK", "OUT"): (2, D("70")),     # old per-type Out
            (D2, "LOADING", "IN"): (1, D("40")),         # old manual Loading In
        }
        self.assertEqual(calc.area_days("MILL", D1, D2, {}, moves)[1]["closing"], {"bags": 8, "kg": D("280.00")})
        loading = calc.area_days("LOADING", D2, D2, {}, moves)[0]
        self.assertEqual(loading["in"], {"bags": 3, "kg": D("110.00")})

    def test_quiet_area_gets_zero_rows(self):
        r = calc.area_days("LOADING", D1, D1, {}, {})
        self.assertEqual(r[0]["closing"], {"bags": 0, "kg": D("0.00")})
        self.assertEqual(set(r[0]), {"date", "opening", "from_yard", "from_mill", "manual_in", "in", "out", "closing"})


class NegativeStockTests(unittest.TestCase):
    def test_loading_consumption_cannot_exceed_what_arrived(self):
        moves = {(D1, "YARD", "IN"): (10, D("500")), (D1, "YARD", "OUT"): (10, D("500")), (D2, "LOADING", "OUT"): (10, D("500.01"))}
        self.assertEqual(calc.first_negative_day(calc.area_net_by_day("LOADING", moves)), D2)
        self.assertIsNone(calc.first_negative_day(calc.area_net_by_day("YARD", moves)))

    def test_milling_out_checked_against_thick_plus_thin(self):
        moves = {(D1, "MILL_THICK", "IN"): (1, D("35")), (D1, "MILL_THIN", "IN"): (1, D("35")), (D1, "MILL", "OUT"): (2, D("70"))}
        self.assertIsNone(calc.first_negative_day(calc.area_net_by_day("MILL", moves)))
        moves[(D1, "MILL", "OUT")] = (2, D("70.01"))
        self.assertEqual(calc.first_negative_day(calc.area_net_by_day("MILL", moves)), D1)

    def test_running_total(self):
        self.assertIsNone(calc.first_negative_day([(D1, 10, D("100")), (D2, -10, D("-100"))]))
        self.assertEqual(calc.first_negative_day([(D1, 10, D("100")), (D2, 0, D("-100.01"))]), D2)
        self.assertEqual(calc.first_negative_day([(D1, -1, D("0"))]), D1)


class CombineTests(unittest.TestCase):
    def test_report_combined_closing_adds_exactly(self):
        yard = calc.amount(55, D("2000.10"))
        mill = calc.amount(25, D("874.20"))
        self.assertEqual(calc.combine([yard, mill]), {"bags": 80, "kg": D("2874.30")})
        self.assertEqual(calc.combine([]), {"bags": 0, "kg": D("0.00")})
