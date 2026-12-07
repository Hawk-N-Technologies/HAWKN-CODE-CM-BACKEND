"""Pure stock maths: no database needed (plain unittest, also run by manage.py test)."""
import unittest
from datetime import date
from decimal import Decimal as D

from apps.stock import calc

D1, D2, D3 = date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 3)


class MillKgTests(unittest.TestCase):
    def test_matches_milling_sheet(self):
        # Dec 1, batch B 2238: thick 22 bags + 0.13 = 7.83 qtl, thin 8 bags + 0.26 = 3.06 qtl
        self.assertEqual(calc.mill_kg(22, D("0.13"), D("0.35")), D("783.00"))
        self.assertEqual(calc.mill_kg(8, D("0.26"), D("0.35")), D("306.00"))
        self.assertEqual(calc.mill_kg(0, D("0.5"), D("0.35")), D("50.00"))


class RunDaysTests(unittest.TestCase):
    def test_closing_carries_forward(self):
        moves = {
            (D1, "YARD", "IN"): (370, D("22892.9")),
            (D3, "YARD", "OUT"): (100, D("6000")),
        }
        rows = calc.run_days(["YARD"], D1, D3, {"YARD": (10, D("500"))}, moves)["YARD"]
        self.assertEqual([r["date"] for r in rows], [D1, D2, D3])
        self.assertEqual(rows[0]["opening"], {"bags": 10, "kg": D("500.00")})
        self.assertEqual(rows[0]["closing"], {"bags": 380, "kg": D("23392.90")})
        self.assertEqual(rows[1]["in"], {"bags": 0, "kg": D("0.00")})  # quiet day
        self.assertEqual(rows[1]["closing"], rows[1]["opening"])
        self.assertEqual(rows[2]["closing"], {"bags": 280, "kg": D("17392.90")})

    def test_every_location_gets_rows_even_without_moves(self):
        rows = calc.run_days(["YARD", "LOADING"], D1, D2, {}, {})
        self.assertEqual(len(rows["LOADING"]), 2)
        self.assertEqual(rows["LOADING"][1]["closing"], {"bags": 0, "kg": D("0.00")})


class FirstNegativeDayTests(unittest.TestCase):
    def test_ok(self):
        self.assertIsNone(calc.first_negative_day([(D1, 10, D("100")), (D2, -10, D("-100"))]))

    def test_kg_goes_negative(self):
        self.assertEqual(calc.first_negative_day([(D1, 10, D("100")), (D2, 0, D("-100.01"))]), D2)

    def test_bags_go_negative(self):
        self.assertEqual(calc.first_negative_day([(D1, -1, D("0"))]), D1)

    def test_same_day_in_and_out_is_fine(self):
        # Order of typing within a day does not matter: only the day's net counts.
        self.assertIsNone(calc.first_negative_day([(D1, 0, D("0"))]))
