"""Writes (with stock check + audit) and report queries. Maths lives in calc.py."""
import zlib
from calendar import monthrange
from datetime import date

from django.db import connection, transaction
from django.db.models import Q, Sum
from django.forms.models import model_to_dict
from django.utils import timezone

from apps.common.exceptions import AppError

from . import calc
from .models import AuditLog, Entry, Location

LOCATIONS = [loc.value for loc in Location]


# ---------------------------------------------------------------------------
# Writes
# ---------------------------------------------------------------------------
def _lock(*locations):
    """Serialise writes per location (Postgres advisory lock, released at commit)."""
    with connection.cursor() as cursor:
        for loc in sorted(set(locations)):  # fixed order: no deadlocks
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", [zlib.crc32(f"hl:{loc}".encode())])


def _net_by_day(location):
    rows = (
        Entry.objects.filter(location=location)
        .values("date")
        .annotate(
            in_bags=Sum("bags", filter=Q(kind=Entry.Kind.IN), default=0),
            out_bags=Sum("bags", filter=Q(kind=Entry.Kind.OUT), default=0),
            in_kg=Sum("kg", filter=Q(kind=Entry.Kind.IN), default=calc.ZERO),
            out_kg=Sum("kg", filter=Q(kind=Entry.Kind.OUT), default=calc.ZERO),
        )
        .order_by("date")
    )
    return [(r["date"], r["in_bags"] - r["out_bags"], r["in_kg"] - r["out_kg"]) for r in rows]


def _check_not_negative(*locations):
    for loc in set(locations):
        day = calc.first_negative_day(_net_by_day(loc))
        if day:
            raise AppError(
                "STOCK_NEGATIVE",
                f"{Location(loc).label} stock would go below zero on {day:%d.%m.%Y}. Check the In entries first.",
                extra={"location": loc, "date": day.isoformat()},
            )


def _snapshot(entry):
    data = model_to_dict(entry, exclude=["created_by", "updated_by"])
    return {k: str(v) if v is not None and not isinstance(v, (int, str)) else v for k, v in data.items()}


def _audit(entry_id, action, user, before=None, after=None):
    AuditLog.objects.create(entry_id=entry_id, action=action, user=user, before=before, after=after)


def create_entry(data, user):
    with transaction.atomic():
        _lock(data["location"])
        entry = Entry.objects.create(**data, created_by=user)
        _check_not_negative(entry.location)  # raising rolls the insert back
        _audit(entry.pk, AuditLog.Action.CREATE, user, after=_snapshot(entry))
    return entry


def update_entry(entry, data, user):
    with transaction.atomic():
        _lock(entry.location, data.get("location", entry.location))
        entry = Entry.objects.select_for_update().get(pk=entry.pk)
        before, old_location = _snapshot(entry), entry.location
        for field, value in data.items():
            setattr(entry, field, value)
        entry.updated_by = user
        entry.save()
        _check_not_negative(old_location, entry.location)
        _audit(entry.pk, AuditLog.Action.UPDATE, user, before=before, after=_snapshot(entry))
    return entry


def delete_entry(entry, user):
    with transaction.atomic():
        _lock(entry.location)
        entry = Entry.objects.select_for_update().get(pk=entry.pk)
        pk, before, location = entry.pk, _snapshot(entry), entry.location
        entry.delete()
        _check_not_negative(location)  # deleting an In can leave later Outs uncovered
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


def parse_month(value):
    """'2026-12' -> (first day, last day). Future days are cut off at today."""
    try:
        year, month = (int(p) for p in (value or "").split("-"))
        first = date(year, month, 1)
    except ValueError:
        raise AppError("INVALID_MONTH", "'month' must look like 2026-12.")
    last = date(year, month, monthrange(year, month)[1])
    return first, min(last, timezone.localdate())


def summary(start, end, locations=LOCATIONS):
    """Day-by-day opening / in / out / closing per location, using two queries."""
    opening = {loc: [0, calc.ZERO] for loc in locations}
    for r in Entry.objects.filter(date__lt=start, location__in=locations).values("location", "kind").annotate(
        bags=Sum("bags"), kg=Sum("kg")
    ):
        sign = 1 if r["kind"] == Entry.Kind.IN else -1
        opening[r["location"]][0] += sign * r["bags"]
        opening[r["location"]][1] += sign * r["kg"]

    moves = {
        (r["date"], r["location"], r["kind"]): (r["bags"], r["kg"])
        for r in Entry.objects.filter(date__range=(start, end), location__in=locations)
        .values("date", "location", "kind")
        .annotate(bags=Sum("bags"), kg=Sum("kg"))
    }
    return calc.run_days(locations, start, end, {k: tuple(v) for k, v in opening.items()}, moves)
