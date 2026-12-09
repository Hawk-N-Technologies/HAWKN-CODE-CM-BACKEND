"""Excel builder: no database needed (plain unittest, also run by manage.py test)."""
import unittest
from datetime import date, datetime
from decimal import Decimal as D
from io import BytesIO

from openpyxl import load_workbook

from apps.stock import calc
from apps.stock.export import LOCATIONS, build_month_workbook, text

D1, D2 = date(2026, 12, 1), date(2026, 12, 2)


def sample():
    moves = {
        (D1, "YARD", "IN"): (370, D("22892.90")),
        (D2, "YARD", "OUT"): (16, D("1000.00")),
        (D2, "MILL_THICK", "IN"): (22, D("783.00")),
        (D2, "MILL_THIN", "IN"): (8, D("306.00")),
    }
    ledger = calc.run_days(LOCATIONS, D1, D2, {}, moves)
    entries = [
        {"id": 1, "date": D1, "location": "YARD", "kind": "IN", "bags": 370, "kg": D("22892.90"), "loose_qtl": None,
         "batch_no": "", "note": "=HYPERLINK(\"http://x\")", "created_by": "clerk1", "updated_by": ""},
        {"id": 2, "date": D2, "location": "MILL_THICK", "kind": "IN", "bags": 22, "kg": D("783.00"),
         "loose_qtl": D("0.13"), "batch_no": "B 2238", "note": "", "created_by": "clerk1", "updated_by": "admin1"},
        {"id": 3, "date": D2, "location": "YARD", "kind": "OUT", "bags": 16, "kg": D("1000.00"), "loose_qtl": None,
         "batch_no": "", "note": "-5 bags short", "created_by": "clerk1", "updated_by": ""},
    ]
    return load_workbook(BytesIO(build_month_workbook(D1, ledger, entries)))


class ExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.wb = sample()

    def test_sheets(self):
        self.assertEqual(self.wb.sheetnames, ["Master", "Yard", "Loading Point", "Thick Husk", "Thin Husk", "Entries"])

    def test_master_matches_report_columns_and_totals(self):
        ws = self.wb["Master"]

        self.assertEqual(
            ws["A1"].value,
            "Husk Stock Master Report · December 2026"
        )

        self.assertEqual(
            [c.value for c in ws[4]],
            [
                "Date",
                "Time",
                "Yard (kg)",
                "Loading Point (kg)",
                "Thin Husk (kg)",
                "Thick Husk (kg)",
                "Total (kg)",
            ],
        )

        self.assertEqual(
            [c.value for c in ws[6]],
            [
                datetime(2026, 12, 2),
                "18:00",
                21892.9,
                0,
                306,
                783,
                22981.9,
            ],
        )

        self.assertEqual(ws["A6"].number_format, "DD.MM.YYYY")
        self.assertEqual(ws["C6"].number_format, "#,##0.00")
        self.assertEqual(ws.max_row, 6)

    def test_location_sheet_daily_ledger(self):
        ws = self.wb["Yard"]
        self.assertEqual([c.value for c in ws[4]][:4], ["Date", "Opening", None, "In"])  # merged group headings
        self.assertEqual([c.value for c in ws[5]], [None, "Bags", "kg", "Bags", "kg", "Bags", "kg", "Bags", "kg"])
        self.assertEqual([c.value for c in ws[7]], [datetime(2026, 12, 2), 370, 22892.9, 0, 0, 16, 1000, 354, 21892.9])
        self.assertIn("A4:A5", {str(r) for r in ws.merged_cells.ranges})

    def test_mill_sheet_in_qtl_with_sheet_words(self):
        ws = self.wb["Thick Husk"]
        self.assertEqual([c.value for c in ws[4]][1:8:2], ["Opening", "Produced", "Moved out", "Closing"])
        self.assertEqual(ws["C5"].value, "qtl")
        self.assertEqual([c.value for c in ws[7]], [datetime(2026, 12, 2), 0, 0, 22, 7.83, 0, 0, 22, 7.83])
        self.assertEqual(self.wb["Loading Point"]["F4"].value, "Consumption")

    def test_entries_sheet(self):
        ws = self.wb["Entries"]
        self.assertEqual([c.value for c in ws[5]],
                         [datetime(2026, 12, 2), "Thick Husk", "Produced", 22, 783, 0.13, 7.83, "B 2238", None,
                          "clerk1", "admin1", 2])
        self.assertEqual(ws.auto_filter.ref, "A3:L6")

    def test_user_text_is_never_a_formula(self):
        ws = self.wb["Entries"]
        self.assertEqual(ws["I4"].value, "'=HYPERLINK(\"http://x\")")
        self.assertEqual(ws["I4"].data_type, "s")
        self.assertEqual(ws["I6"].value, "'-5 bags short")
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
        self.assertEqual(self.wb["Yard"].print_title_rows, "$4:$5")

    def test_empty_month_still_builds(self):
        ledger = calc.run_days(LOCATIONS, D1, D1, {}, {})
        wb = load_workbook(BytesIO(build_month_workbook(D1, ledger, [])))
        self.assertEqual(wb["Master"].max_row, 5)
        self.assertEqual(wb["Entries"].auto_filter.ref, "A3:L3")
