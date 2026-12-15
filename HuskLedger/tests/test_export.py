"""Excel builder: no database needed (plain unittest, also run by manage.py test)."""
import unittest
from datetime import date, datetime
from decimal import Decimal as D
from io import BytesIO

from openpyxl import load_workbook

from apps.stock import calc
from apps.stock.export import build_workbook, text

D1, D2 = date(2026, 12, 1), date(2026, 12, 2)
SHEETS = ["Yard Husk Stock", "New Milling Husk Stock", "Husk Loading Area", "Report", "Loading Consumption", "Entries"]


def sample():
    moves = {
        (D1, "YARD", "IN"): (200, D("7000.00")),
        (D1, "MILL_THICK", "IN"): (22, D("783.00")),
        (D1, "MILL_THIN", "IN"): (8, D("306.00")),
        (D2, "YARD", "OUT"): (145, D("5000.00")),
        (D2, "MILL", "OUT"): (5, D("215.00")),
        (D2, "LOADING", "OUT"): (100, D("3000.00")),
    }
    rows = {a: calc.area_days(a, D1, D2, {}, moves) for a in calc.AREAS}
    for row in rows["MILL"]:
        row["thick"]["loose_qtl"] = D("0.13") if row["date"] == D1 else D("0")
        row["thin"]["loose_qtl"] = D("0.26") if row["date"] == D1 else D("0")
    entries = [
        {"id": 1, "date": D1, "location": "YARD", "kind": "IN", "bags": 200, "kg": D("7000.00"), "loose_qtl": None,
         "batch_no": "", "note": "=HYPERLINK(\"http://x\")", "created_by": "clerk1", "updated_by": ""},
        {"id": 2, "date": D1, "location": "MILL_THICK", "kind": "IN", "bags": 22, "kg": D("783.00"),
         "loose_qtl": D("0.13"), "batch_no": "B 2238", "note": "", "created_by": "clerk1", "updated_by": "admin1"},
        {"id": 3, "date": D2, "location": "MILL", "kind": "OUT", "bags": 5, "kg": D("215.00"), "loose_qtl": None,
         "batch_no": "", "note": "-5 bags short", "created_by": "clerk1", "updated_by": ""},
        {"id": 4, "date": D2, "location": "LOADING", "kind": "OUT", "bags": 100, "kg": D("3000.00"), "loose_qtl": None,
         "batch_no": "", "note": "", "created_by": "clerk1", "updated_by": ""},
    ]
    return load_workbook(BytesIO(build_workbook(D1, D2, rows, entries)))


def values(ws, row):
    return [c.value for c in ws[row]]


class ExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.wb = sample()

    def test_sheets_and_titles(self):
        self.assertEqual(self.wb.sheetnames, SHEETS)
        self.assertEqual(self.wb["Yard Husk Stock"]["A1"].value, "Yard Husk Stock · 01.12.2026 – 02.12.2026")
        self.assertNotIn("Master", self.wb.sheetnames)

    def test_yard_bags_then_kgs_and_three_out_columns(self):
        ws = self.wb["Yard Husk Stock"]
        self.assertEqual(values(ws, 4)[:7], ["Date", "Opening", None, "In (purchase)", None, "Out", None])
        self.assertEqual(values(ws, 5), [None, "Bags", "Kgs", "Bags", "Kgs", "Bags", "Avg Wt (kg/bag)", "Kgs", "Bags", "Kgs"])
        self.assertEqual(values(ws, 6), [datetime(2026, 12, 1), 0, 0, 200, 7000, 0, None, 0, 200, 7000])
        self.assertEqual(values(ws, 7), [datetime(2026, 12, 2), 200, 7000, 0, 0, 145, 34.483, 5000, 55, 2000])
        self.assertIn("A4:A5", {str(r) for r in ws.merged_cells.ranges})

    def test_new_milling_order_opening_thick_thin_total_out_closing(self):
        ws = self.wb["New Milling Husk Stock"]
        groups = [v for v in values(ws, 4) if v]
        self.assertEqual(groups, ["Date", "Opening", "Thick Husk", "Thin Husk", "Total (Thick + Thin)", "Out (total)", "Closing"])
        self.assertEqual(values(ws, 5), [None, "Bags", "Qtl", "Bags", "Loose Qty", "Qtl", "Bags", "Loose Qty", "Qtl",
                                         "Bags", "Qtl", "Bags", "Avg Wt (qtl/bag)", "Qtl", "Bags", "Qtl"])
        self.assertEqual(values(ws, 6), [datetime(2026, 12, 1), 0, 0, 22, 0.13, 7.83, 8, 0.26, 3.06, 30, 10.89, 0, None, 0, 30, 10.89])
        self.assertEqual(values(ws, 7), [datetime(2026, 12, 2), 30, 10.89, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0.43, 2.15, 25, 8.74])

    def test_loading_in_is_automatic_total(self):
        ws = self.wb["Husk Loading Area"]
        self.assertEqual(ws["D4"].value, "In (Yard + New Milling)")
        self.assertEqual(values(ws, 7), [datetime(2026, 12, 2), 0, 0, 150, 5215, 100, 3000, 50, 2215])

    def test_report_closings_and_combined(self):
        ws = self.wb["Report"]
        self.assertEqual([v for v in values(ws, 4) if v],
                         ["Date", "Yard Husk Stock closing", "New Milling Husk Stock closing", "Husk Loading Area closing", "Combined closing"])
        self.assertEqual(values(ws, 7), [datetime(2026, 12, 2), 55, 2000, 25, 874, 50, 2215, 130, 5089])

    def test_loading_consumption_per_day_and_total(self):
        ws = self.wb["Loading Consumption"]
        self.assertEqual(ws["A1"].value, "Loading Consumption · 01.12.2026 – 02.12.2026")
        self.assertEqual([v for v in values(ws, 4) if v], ["Date", "Consumption"])
        self.assertEqual(values(ws, 5), [None, "Bags", "Avg Wt (kg/bag)", "Kgs"])
        self.assertEqual(values(ws, 6), [datetime(2026, 12, 1), 0, None, 0])
        self.assertEqual(values(ws, 7), [datetime(2026, 12, 2), 100, 30, 3000])
        self.assertEqual(values(ws, 8), ["Total", 100, 30, 3000])
        self.assertTrue(ws["D8"].font.bold)
        self.assertEqual(ws.max_row, 8)

    def test_entries_sheet(self):
        ws = self.wb["Entries"]
        self.assertEqual(values(ws, 5), [datetime(2026, 12, 1), "New Milling Husk Stock", "Thick Husk", "Produced", 22, 783,
                                         0.13, 7.83, "B 2238", None, "clerk1", "admin1", 2])
        self.assertEqual(values(ws, 6)[1:4], ["New Milling Husk Stock", "New Milling", "Out"])
        self.assertEqual(values(ws, 7)[1:4], ["Husk Loading Area", "Husk Loading Area", "Consumption"])
        self.assertEqual(ws.auto_filter.ref, "A3:M7")

    def test_user_text_is_never_a_formula(self):
        ws = self.wb["Entries"]
        self.assertEqual(ws["J4"].value, "'=HYPERLINK(\"http://x\")")
        self.assertEqual(ws["J6"].value, "'-5 bags short")
        self.assertEqual(text("B 2238"), "B 2238")
        self.assertEqual(text(None), "")
        for sheet in self.wb:
            for row in sheet.iter_rows():
                for cell in row:
                    self.assertNotEqual(cell.data_type, "f", f"{sheet.title}!{cell.coordinate} is a formula")

    def test_every_sheet_prints_one_page_wide(self):
        for ws in self.wb:
            with self.subTest(sheet=ws.title):
                self.assertEqual(ws.page_setup.orientation, "landscape")
                self.assertTrue(ws.sheet_properties.pageSetUpPr.fitToPage)
                self.assertEqual((ws.page_setup.fitToWidth, ws.page_setup.fitToHeight), (1, 0))

    def test_empty_period_still_builds(self):
        rows = {a: calc.area_days(a, D1, D1, {}, {}) for a in calc.AREAS}
        for row in rows["MILL"]:
            row["thick"]["loose_qtl"] = row["thin"]["loose_qtl"] = D("0")
        wb = load_workbook(BytesIO(build_workbook(D1, D1, rows, [])))
        self.assertEqual(wb["Yard Husk Stock"].max_row, 6)
        self.assertEqual(wb["Entries"].auto_filter.ref, "A3:M3")
