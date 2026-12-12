"""Writes (with stock check + audit) and report queries. Maths lives in calc.py."""
import zlib
from datetime import date

from django.db import connection, transaction
from django.db.models import Sum
from django.forms.models import model_to_dict
from django.utils import timezone

from apps.common.exceptions import AppError

from . import calc
from .models import AuditLog, Entry

MAX_RANGE_DAYS = 366

# ---------------------------------------------------------------------------
# Writes
# ---------------------------------------------------------------------------
def _lock():
    """One lock for all stock writes: a Yard or New Milling Out also changes the
    Husk Loading Area, so areas are no longer independent (Postgres advisory
    lock, released at commit)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [zlib.crc32(b"hl:stock")])


def _totals(queryset, by_day):
    """Entry rows -> {(day, location, kind) | (location, kind): (bags, kg)} in one query."""
    fields = ("date", "location", "kind") if by_day else ("location", "kind")
    return {
        tuple(r[f] for f in fields): (r["bags"], r["kg"])
        for r in queryset.values(*fields).annotate(bags=Sum("bags"), kg=Sum("kg"))
    }


def _check_not_negative():
    """No area may go below zero on any day (Loading In counts Yard + New Milling Out)."""
    moves = _totals(Entry.objects.all(), by_day=True)
    for area in calc.AREAS:
        day = calc.first_negative_day(calc.area_net_by_day(area, moves))
        if day:
            raise AppError(
                "STOCK_NEGATIVE",
                f"{calc.AREA_SHORT[area]} stock would go below zero on {day:%d.%m.%Y}. Check the In entries first.",
                extra={"area": area, "date": day.isoformat()},
            )


def _snapshot(entry):
    data = model_to_dict(entry, exclude=["created_by", "updated_by"])
    return {k: str(v) if v is not None and not isinstance(v, (int, str)) else v for k, v in data.items()}


def _audit(entry_id, action, user, before=None, after=None):
    AuditLog.objects.create(entry_id=entry_id, action=action, user=user, before=before, after=after)


def create_entry(data, user):
    with transaction.atomic():
        _lock()
        entry = Entry.objects.create(**data, created_by=user)
        _check_not_negative()  # raising rolls the insert back
        _audit(entry.pk, AuditLog.Action.CREATE, user, after=_snapshot(entry))
    return entry


def update_entry(entry, data, user):
    with transaction.atomic():
        _lock()
        entry = Entry.objects.select_for_update().get(pk=entry.pk)
        before = _snapshot(entry)
        for field, value in data.items():
            setattr(entry, field, value)
        entry.updated_by = user
        entry.save()
        _check_not_negative()
        _audit(entry.pk, AuditLog.Action.UPDATE, user, before=before, after=_snapshot(entry))
    return entry


def delete_entry(entry, user):
    with transaction.atomic():
        _lock()
        entry = Entry.objects.select_for_update().get(pk=entry.pk)
        pk, before = entry.pk, _snapshot(entry)
        entry.delete()
        _check_not_negative()  # deleting an In (or a Yard Out feeding Loading) can leave later Outs uncovered
        _audit(pk, AuditLog.Action.DELETE, user, before=before)


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------
def parse_day(value, field="date"):
    if not value:
        return timezone.localdate()
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise AppError("INVALID_DATE", f"'{field}' must be a date like 2026-12-07.")


def parse_range(from_value, to_value):
    """
    Calendar filter. `to` defaults to today; `from` is optional and defaults to the
    1st of the `to` month (to = 10 Dec -> 1 Dec .. 10 Dec). Days after today are cut off.
    """
    end = parse_day(to_value, "to")
    start = parse_day(from_value, "from") if from_value else end.replace(day=1)
    if start > end:
        raise AppError("INVALID_RANGE", "'From' must be on or before 'To'.")
    if (end - start).days >= MAX_RANGE_DAYS:
        raise AppError("RANGE_TOO_LONG", f"Choose at most {MAX_RANGE_DAYS} days.")
    return start, min(end, timezone.localdate())


def parse_areas(value):
    """'YARD,MILL' -> ['YARD', 'MILL'] in the fixed order; empty -> all three."""
    if not value:
        return list(calc.AREAS)
    asked = {a.strip().upper() for a in value.split(",") if a.strip()}
    unknown = asked - set(calc.AREAS)
    if unknown or not asked:
        raise AppError("INVALID_AREA", f"'areas' must be from {', '.join(calc.AREAS)}.")
    return [a for a in calc.AREAS if a in asked]


def area_rows(area, start, end):
    """Day-by-day table of one area (two queries; Milling adds loose qtl per type)."""
    rows = all_area_rows(start, end, [area])[area]
    if area == "MILL" and rows:
        loose = {
            (r["date"], r["location"]): r["loose"] or calc.ZERO
            for r in Entry.objects.filter(date__range=(start, end), kind=Entry.Kind.IN, location__in=("MILL_THICK", "MILL_THIN"))
            .values("date", "location").annotate(loose=Sum("loose_qtl"))
        }
        for row in rows:
            row["thick"]["loose_qtl"] = loose.get((row["date"], "MILL_THICK"), calc.ZERO)
            row["thin"]["loose_qtl"] = loose.get((row["date"], "MILL_THIN"), calc.ZERO)
    return rows


def all_area_rows(start, end, areas=calc.AREAS):
    """{area: rows} for several areas, sharing the same two queries."""
    if start > end:
        return {area: [] for area in areas}
    before = _totals(Entry.objects.filter(date__lt=start), by_day=False)
    moves = _totals(Entry.objects.filter(date__range=(start, end)), by_day=True)
    return {area: calc.area_days(area, start, end, before, moves) for area in areas}


def report_days(areas, start, end):
    """Closing stock per chosen area per day, plus their sum when more than one is chosen."""
    rows = all_area_rows(start, end, areas)
    days = []
    for i in range(len(rows[areas[0]])):
        closings = {area: rows[area][i]["closing"] for area in areas}
        day = {"date": rows[areas[0]][i]["date"], **closings}
        if len(areas) > 1:
            day["combined"] = calc.combine(list(closings.values()))
        days.append(day)
    return days
