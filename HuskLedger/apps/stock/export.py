"""
Monthly Excel workbook. No Django imports (like calc.py), so it is easy to test.

Sheets: Master, one per location (daily opening / in / out / closing), Entries.
Input is what services.summary() and the Entry rows already give the API, so the
file always shows the same numbers as the screen.
"""
from datetime import date
from decimal import Decimal
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

LOCATIONS = ["YARD", "LOADING", "MILL_THICK", "MILL_THIN"]
LABELS = {"YARD": "Yard", "LOADING": "Loading Point", "MILL_THICK": "Thick Husk", "MILL_THIN": "Thin Husk"}
MILL = {"MILL_THICK", "MILL_THIN"}
KIND_LABELS = {  # same words as the app
    "YARD": {"IN": "In", "OUT": "Out"},
    "LOADING": {"IN": "In", "OUT": "Consumption"},
    "MILL_THICK": {"IN": "Produced", "OUT": "Moved out"},
    "MILL_THIN": {"IN": "Produced", "OUT": "Moved out"},
}
MASTER_ORDER = ["YARD", "LOADING", "MILL_THIN", "MILL_THICK"]  # column order of the Husk Stock Master Report

DATE_FMT = "DD.MM.YYYY"
KG_FMT = "#,##0.00"
QTL_FMT = "#,##0.00"
BAGS_FMT = "#,##0"
BOLD = Font(bold=True)
TITLE = Font(bold=True, size=13)
HEAD_FILL = PatternFill("solid", fgColor="E7E9EC")
THIN = Side(style="thin", color="B7BCC4")
BOX = Border(top=THIN, bottom=THIN, left=THIN, right=THIN)
CENTER = Alignment(horizontal="center", vertical="center")
UNSAFE_START = ("=", "+", "-", "@", "\t", "\r")


def text(value) -> str:
    """User text is never run as a formula when the file is opened (CSV/formula injection)."""
    value = "" if value is None else str(value)
    return f"'{value}" if value.startswith(UNSAFE_START) else value


def qtl(kg) -> Decimal:
    return Decimal(kg) / 100


def _head(ws, row, values):
    for col, value in enumerate(values, start=1):
        cell = ws.cell(row=row, column=col, value=value)
        cell.font, cell.fill, cell.border, cell.alignment = BOLD, HEAD_FILL, BOX, CENTER


def _row(ws, row, values, formats):
    for col, (value, fmt) in enumerate(zip(values, formats), start=1):
        cell = ws.cell(row=row, column=col, value=value)
        cell.border = BOX
        if fmt:
            cell.number_format = fmt


def _print_setup(ws, header_rows):
    """A4 landscape, one page wide, header rows repeated on every printed page."""
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.print_title_rows = header_rows


def _widths(ws, widths):
    for col, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(col)].width = width


def _master(ws, title, ledger, report_times=None):
    ws.title = "Master"
    ws["A1"] = f"Husk Stock Master Report · {title}"
    ws["A1"].font = TITLE
    ws["A2"] = "Closing stock at the end of each day, in kg."
    _head(ws, 4, ["Date", "Time"] + [f"{LABELS[loc]} (kg)" for loc in MASTER_ORDER] + ["Total (kg)"])
    days = ledger[LOCATIONS[0]]
    for i, day in enumerate(days):
        closing = [ledger[loc][i]["closing"]["kg"] for loc in MASTER_ORDER]
        _row(ws, 5 + i, [day["date"], (report_times or {}).get(day["date"], "18:00"), *closing, sum(closing, Decimal(0))], [DATE_FMT, None] + [KG_FMT] * 5)
        ws.cell(row=5 + i, column=7).font = BOLD
    ws.freeze_panes = "C5"
    _widths(ws, [13, 12, 14, 19, 16, 16, 15])
    _print_setup(ws, "4:4")


def _location(ws, title, loc, days):
    mill = loc in MILL
    unit = "qtl" if mill else "kg"
    fmt = QTL_FMT if mill else KG_FMT
    ws.title = LABELS[loc]
    ws["A1"] = f"{LABELS[loc]} · {title}"
    ws["A1"].font = TITLE
    ws["A2"] = f"Weights in {unit}." + (" 1 qtl = 100 kg." if mill else "")
    groups = ["Opening", KIND_LABELS[loc]["IN"], KIND_LABELS[loc]["OUT"], "Closing"]
    _head(ws, 4, ["Date"] + [g for g in groups for _ in (0, 1)])
    _head(ws, 5, [""] + ["Bags", unit] * 4)
    ws.merge_cells("A4:A5")
    for g in range(4):
        ws.merge_cells(start_row=4, start_column=2 + 2 * g, end_row=4, end_column=3 + 2 * g)
    for i, day in enumerate(days):
        values, formats = [day["date"]], [DATE_FMT]
        for part in ("opening", "in", "out", "closing"):
            kg = day[part]["kg"]
            values += [day[part]["bags"], qtl(kg) if mill else kg]
            formats += [BAGS_FMT, fmt]
        _row(ws, 6 + i, values, formats)
    ws.freeze_panes = "B6"
    _widths(ws, [13] + [9, 13] * 4)
    _print_setup(ws, "4:5")


def _entries(ws, title, entries):
    ws.title = "Entries"
    ws["A1"] = f"Entries · {title}"
    ws["A1"].font = TITLE
    _head(ws, 3, ["Date", "Location", "Type", "Bags", "Weight (kg)", "Loose (qtl)", "Qtl", "Batch no.",
                  "Note", "Entered by", "Edited by", "Entry ID"])
    for i, e in enumerate(entries):
        mill = e["location"] in MILL
        _row(
            ws, 4 + i,
            [e["date"], LABELS[e["location"]], KIND_LABELS[e["location"]][e["kind"]], e["bags"], e["kg"],
             e["loose_qtl"] if mill else None, qtl(e["kg"]) if mill else None, text(e["batch_no"]),
             text(e["note"]), text(e["created_by"]), text(e["updated_by"] or ""), e["id"]],
            [DATE_FMT, None, None, BAGS_FMT, KG_FMT, QTL_FMT, QTL_FMT, None, None, None, None, None],
        )
    ws.freeze_panes = "A4"
    ws.auto_filter.ref = f"A3:L{max(3, 3 + len(entries))}"
    _widths(ws, [13, 15, 13, 8, 14, 11, 9, 12, 30, 14, 14, 9])
    _print_setup(ws, "3:3")


def build_month_workbook(first: date, ledger: dict, entries: list, report_times=None) -> bytes:
    """
    first:   first day of the month
    ledger:  {location: [{date, opening, in, out, closing}, ...]}  (services.summary)
    entries: [{id, date, location, kind, bags, kg, loose_qtl, batch_no, note, created_by, updated_by}, ...]
    """
    title = first.strftime("%B %Y")
    wb = Workbook()
    _master(wb.active, title, ledger, report_times)
    for loc in LOCATIONS:
        _location(wb.create_sheet(), title, loc, ledger[loc])
    _entries(wb.create_sheet(), title, entries)
    out = BytesIO()
    wb.save(out)
    return out.getvalue()
