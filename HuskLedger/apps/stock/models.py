"""
Only stock movements are stored. Opening, closing, the Husk Loading Area In and the report are
always calculated from these rows (see calc.py / services.py), never typed.
"""
from django.conf import settings
from django.db import models


class Location(models.TextChoices):
    YARD = "YARD", "Yard"
    LOADING = "LOADING", "Husk Loading Area"
    MILL_THICK = "MILL_THICK", "Thick Husk"
    MILL_THIN = "MILL_THIN", "Thin Husk"
    MILL = "MILL", "New Milling"  # New Milling Out, one total for thick + thin (P8)


# Milling production is entered as bags + loose qtl; kg is calculated.
MILL_LOCATIONS = {Location.MILL_THICK, Location.MILL_THIN}

# Which entries belong to which area's page (P8)
AREA_LOCATIONS = {
    "YARD": [Location.YARD],
    "MILL": [Location.MILL_THICK, Location.MILL_THIN, Location.MILL],
    "LOADING": [Location.LOADING],
}


class Entry(models.Model):
    class Kind(models.TextChoices):
        IN = "IN", "In"
        OUT = "OUT", "Out"  # dispatch / consumption / moved on

    date = models.DateField()
    location = models.CharField(max_length=16, choices=Location.choices)
    kind = models.CharField(max_length=8, choices=Kind.choices)
    bags = models.PositiveIntegerField(default=0)
    kg = models.DecimalField(max_digits=12, decimal_places=2)
    loose_qtl = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    batch_no = models.CharField(max_length=32, blank=True)
    note = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+", null=True, blank=True
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "hl_entry"
        ordering = ["date", "id"]
        verbose_name_plural = "entries"
        indexes = [models.Index(fields=["location", "date"], name="hl_entry_loc_date")]
        constraints = [
            models.CheckConstraint(condition=models.Q(kg__gt=0), name="hl_entry_kg_positive"),
            models.CheckConstraint(
                condition=models.Q(location__in=["YARD", "LOADING", "MILL_THICK", "MILL_THIN", "MILL"]),
                name="hl_entry_location_valid",
            ),
            models.CheckConstraint(condition=models.Q(kind__in=["IN", "OUT"]), name="hl_entry_kind_valid"),
        ]

    def __str__(self) -> str:
        return f"{self.date} {self.location} {self.kind} {self.kg} kg"


class AuditLog(models.Model):
    """Who created, changed or deleted which entry, with before/after values."""

    class Action(models.TextChoices):
        CREATE = "CREATE", "Created"
        UPDATE = "UPDATE", "Updated"
        DELETE = "DELETE", "Deleted"

    entry_id = models.PositiveBigIntegerField(db_index=True)  # not a FK: survives deletes
    action = models.CharField(max_length=8, choices=Action.choices)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    before = models.JSONField(null=True, blank=True)
    after = models.JSONField(null=True, blank=True)
    at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "hl_audit_log"
        ordering = ["-at", "-id"]

    def __str__(self) -> str:
        return f"{self.action} entry {self.entry_id}"


class DailyReportTime(models.Model):
    """User-selected reporting time for a daily Husk Stock Master row.

    Not used since P8 (the Master report was removed); the table and its rows are kept.
    """

    report_date = models.DateField(unique=True)
    report_time = models.TimeField(default="18:00")
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+", null=True, blank=True
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "hl_daily_report_time"
        ordering = ["report_date"]

    def __str__(self):
        return f"{self.report_date} {self.report_time}"
