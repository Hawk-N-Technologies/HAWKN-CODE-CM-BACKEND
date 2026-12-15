"""
Excel workbook for a date range. No Django imports (like calc.py), so it is easy to test.

Sheets: Yard Husk Stock, New Milling Husk Stock, Husk Loading Area, Report, Loading Consumption, Entries.
Input is what services.all_area_rows() and the Entry rows already give the API, so the
file always shows the same numbers as the screen.
"""
from datetime import date
from decimal import Decimal
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

AREA_LABELS = {"YARD": "Yard Husk Stock", "MILL": "New Milling Husk Stock", "LOADING": "Husk Loading Area"}
LOCATION_AREA = {"YARD": "Yard Husk Stock", "MILL_THICK": "New Milling Husk Stock", "MILL_THIN": "New Milling Husk Stock",
                 "MILL": "New Milling Husk Stock", "LOADING": "Husk Loading Area"}
LOCATION_LABELS = {"YARD": "Yard", "MILL_THICK": "Thick Husk", "MILL_THIN": "Thin Husk", "MILL": "New Milling", "LOADING": "Husk Loading Area"}
KIND_LABELS = {  # same words as the app; "(before P8)" = entry types no longer accepted
    "YARD": {"IN": "In", "OUT": "Out"},
    "MILL_THICK": {"IN": "Produced", "OUT": "Out (before P8)"},
    "MILL_THIN": {"IN": "Produced", "OUT": "Out (before P8)"},
    "MILL": {"OUT": "Out"},
    "LOADING": {"IN": "In (before P8)", "OUT": "Consumption"},
}
QTL_LOCATIONS = {"MILL_THICK", "MILL_THIN", "MILL"}

DATE_FMT = "DD.MM.YYYY"
KG_FMT = "#,##0.00"
QTL_FMT = "#,##0.00"
AVG_FMT = "#,##0.000"
BAGS_FMT = "#,##0"
BOLD = Font(bold=True)
TITLE = Font(bold=True, size=13)
HEAD_FILL = PatternFill("solid", fgColor="E7E9EC")
THIN = Side(style="thin", color="B7BCC4")
BOX = Border(top=THIN, bottom=THIN, left=THIN, right=THIN)
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
UNSAFE_START = ("=", "+", "-", "@", "\t", "\r")


def text(value) -> str:
    """User text is never run as a formula when the file is opened (CSV/formula injection)."""
    value = "" if value is None else str(value)
    return f"'{value}" if value.startswith(UNSAFE_START) else value


def qtl(kg) -> Decimal:
    return Decimal(kg) / 100


def avg(weight, bags):
    """Average weight per bag, or empty when no bags."""
    return (Decimal(weight) / bags).quantize(Decimal("0.001")) if bags else None


def _head(ws, row, values):
    for col, value in enumerate(values, start=1):
        cell = ws.cell(row=row, column=col, value=value)
        cell.font, cell.fill, cell.border, cell.alignment = BOLD, HEAD_FILL, BOX, CENTER


def _groups(ws, row, groups):
    """Top header row: [(label, width_in_columns), ...] merged across their columns."""
    col = 1
    for label, span in groups:
        for c in range(col, col + span):
            cell = ws.cell(row=row, column=c, value=label if c == col else None)
            cell.font, cell.fill, cell.border, cell.alignment = BOLD, HEAD_FILL, BOX, CENTER
        if span > 1:
            ws.merge_cells(start_row=row, start_column=col, end_row=row, end_column=col + span - 1)
        col += span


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


def _sheet(ws, name, period, note, groups, heads, rows, widths):
    """Title, note, two header rows (group + column), data rows, freeze, print setup."""
    ws.title = name
    ws["A1"] = f"{name} · {period}"
    ws["A1"].font = TITLE
    ws["A2"] = note
    _groups(ws, 4, groups)
    _head(ws, 5, heads)
    ws.merge_cells("A4:A5")
    for i, (values, formats) in enumerate(rows):
        _row(ws, 6 + i, values, formats)
    ws.freeze_panes = "B6"
    _widths(ws, widths)
    _print_setup(ws, "4:5")


def _yard(ws, period, rows):
    data = []
    for d in rows:
        o, i, out, c = d["opening"], d["in"], d["out"], d["closing"]
        data.append((
            [d["date"], o["bags"], o["kg"], i["bags"], i["kg"], out["bags"], avg(out["kg"], out["bags"]), out["kg"], c["bags"], c["kg"]],
            [DATE_FMT, BAGS_FMT, KG_FMT, BAGS_FMT, KG_FMT, BAGS_FMT, AVG_FMT, KG_FMT, BAGS_FMT, KG_FMT],
        ))
    _sheet(
        ws, "Yard Husk Stock", period, "Husk bought from outside. Weights in kg. Out goes to the Husk Loading Area.",
        [("Date", 1), ("Opening", 2), ("In (purchase)", 2), ("Out", 3), ("Closing", 2)],
        ["", "Bags", "Kgs", "Bags", "Kgs", "Bags", "Avg Wt (kg/bag)", "Kgs", "Bags", "Kgs"],
        data, [13, 9, 13, 9, 13, 9, 11, 13, 9, 13],
    )


def _mill(ws, period, rows):
    data = []
    for d in rows:
        o, th, tn, out, c, prod = d["opening"], d["thick"], d["thin"], d["out"], d["closing"], d["in"]
        data.append((
            [d["date"], o["bags"], qtl(o["kg"]),
             th["bags"], th.get("loose_qtl", Decimal(0)), qtl(th["kg"]),
             tn["bags"], tn.get("loose_qtl", Decimal(0)), qtl(tn["kg"]),
             prod["bags"], qtl(prod["kg"]),
             out["bags"], avg(qtl(out["kg"]), out["bags"]), qtl(out["kg"]),
             c["bags"], qtl(c["kg"])],
            [DATE_FMT, BAGS_FMT, QTL_FMT, BAGS_FMT, QTL_FMT, QTL_FMT, BAGS_FMT, QTL_FMT, QTL_FMT,
             BAGS_FMT, QTL_FMT, BAGS_FMT, AVG_FMT, QTL_FMT, BAGS_FMT, QTL_FMT],
        ))
    # Client's order (P9): Opening, Thick, Thin, Total (thick + thin), Out, Closing
    _sheet(
        ws, "New Milling Husk Stock", period,
        "Husk made in the factory. Weights in qtl (1 qtl = 100 kg). Out is one total for thick + thin and goes to the Husk Loading Area.",
        [("Date", 1), ("Opening", 2), ("Thick Husk", 3), ("Thin Husk", 3), ("Total (Thick + Thin)", 2), ("Out (total)", 3), ("Closing", 2)],
        ["", "Bags", "Qtl", "Bags", "Loose Qty", "Qtl", "Bags", "Loose Qty", "Qtl", "Bags", "Qtl", "Bags", "Avg Wt (qtl/bag)", "Qtl", "Bags", "Qtl"],
        data, [13] + [9, 10] + [8, 9, 10] * 2 + [9, 10] + [8, 11, 10] + [9, 10],
    )


def _loading(ws, period, rows):
    data = []
    for d in rows:
        o, i, out, c = d["opening"], d["in"], d["out"], d["closing"]
        data.append((
            [d["date"], o["bags"], o["kg"], i["bags"], i["kg"], out["bags"], out["kg"], c["bags"], c["kg"]],
            [DATE_FMT, BAGS_FMT, KG_FMT, BAGS_FMT, KG_FMT, BAGS_FMT, KG_FMT, BAGS_FMT, KG_FMT],
        ))
    _sheet(
        ws, "Husk Loading Area", period, "In = Yard Out + New Milling Out (filled automatically). Weights in kg.",
        [("Date", 1), ("Opening", 2), ("In (Yard + New Milling)", 2), ("Consumption", 2), ("Closing", 2)],
        ["", "Bags", "Kgs", "Bags", "Kgs", "Bags", "Kgs", "Bags", "Kgs"],
        data, [13, 9, 13, 9, 13, 9, 13, 9, 13],
    )


def _report(ws, period, rows):
    areas = ["YARD", "MILL", "LOADING"]
    data = []
    for i, d in enumerate(rows["YARD"]):
        closings = [rows[a][i]["closing"] for a in areas]
        bags = sum(c["bags"] for c in closings)
        kg = sum((c["kg"] for c in closings), Decimal(0))
        values = [d["date"]]
        for c in closings:
            values += [c["bags"], c["kg"]]
        data.append((values + [bags, kg], [DATE_FMT] + [BAGS_FMT, KG_FMT] * 4))
    _sheet(
        ws, "Report", period, "Closing stock at the end of each day, in kg. Combined = all three added together.",
        [("Date", 1)] + [(f"{AREA_LABELS[a]} closing", 2) for a in areas] + [("Combined closing", 2)],
        [""] + ["Bags", "Kgs"] * 4,
        data, [13] + [9, 14] * 4,
    )
    for r in range(6, 6 + len(data)):
        ws.cell(row=r, column=9).font = BOLD


def _consumption(ws, period, rows):
    """Husk Loading Area consumption per day, with the total for the period (P9)."""
    data = []
    bags, kg = 0, Decimal(0)
    for d in rows:
        out = d["out"]
        bags += out["bags"]
        kg += out["kg"]
        data.append(([d["date"], out["bags"], avg(out["kg"], out["bags"]), out["kg"]], [DATE_FMT, BAGS_FMT, AVG_FMT, KG_FMT]))
    data.append((["Total", bags, avg(kg, bags), kg], [None, BAGS_FMT, AVG_FMT, KG_FMT]))
    _sheet(
        ws, "Loading Consumption", period, "Husk used from the Husk Loading Area each day. Weights in kg.",
        [("Date", 1), ("Consumption", 3)],
        ["", "Bags", "Avg Wt (kg/bag)", "Kgs"],
        data, [13, 10, 14, 15],
    )
    total_row = 6 + len(data) - 1
    for col in range(1, 5):
        ws.cell(row=total_row, column=col).font = BOLD


def _entries(ws, period, entries):
    ws.title = "Entries"
    ws["A1"] = f"Entries · {period}"
    ws["A1"].font = TITLE
    _head(ws, 3, ["Date", "Section", "Location", "Type", "Bags", "Weight (kg)", "Loose (qtl)", "Qtl", "Batch no.",
                  "Note", "Entered by", "Edited by", "Entry ID"])
    for i, e in enumerate(entries):
        in_qtl = e["location"] in QTL_LOCATIONS
        _row(
            ws, 4 + i,
            [e["date"], LOCATION_AREA[e["location"]], LOCATION_LABELS[e["location"]], KIND_LABELS[e["location"]][e["kind"]],
             e["bags"], e["kg"], e["loose_qtl"] if e["location"] in ("MILL_THICK", "MILL_THIN") else None,
             qtl(e["kg"]) if in_qtl else None, text(e["batch_no"]), text(e["note"]), text(e["created_by"]),
             text(e["updated_by"] or ""), e["id"]],
            [DATE_FMT, None, None, None, BAGS_FMT, KG_FMT, QTL_FMT, QTL_FMT, None, None, None, None, None],
        )
    ws.freeze_panes = "A4"
    ws.auto_filter.ref = f"A3:M{max(3, 3 + len(entries))}"
    _widths(ws, [13, 22, 16, 15, 8, 13, 11, 9, 12, 30, 14, 14, 9])
    _print_setup(ws, "3:3")


def build_workbook(start: date, end: date, rows: dict, entries: list) -> bytes:
    """
    rows:    {"YARD": [...], "MILL": [...], "LOADING": [...]}  (services.all_area_rows; MILL with loose qtl)
    entries: [{id, date, location, kind, bags, kg, loose_qtl, batch_no, note, created_by, updated_by}, ...]
    """
    period = f"{start:%d.%m.%Y} – {end:%d.%m.%Y}"
    wb = Workbook()
    _yard(wb.active, period, rows["YARD"])
    _mill(wb.create_sheet(), period, rows["MILL"])
    _loading(wb.create_sheet(), period, rows["LOADING"])
    _report(wb.create_sheet(), period, rows)
    _consumption(wb.create_sheet(), period, rows["LOADING"])
    _entries(wb.create_sheet(), period, entries)
    out = BytesIO()
    wb.save(out)
    return out.getvalue()
