"""
Only stock movements are stored. Opening, closing and the master report are
always calculated from these rows (see calc.py / services.py), never typed.
"""
from django.conf import settings
from django.db import models


class Location(models.TextChoices):
    YARD = "YARD", "Yard"
    LOADING = "LOADING", "Loading Point"
    MILL_THICK = "MILL_THICK", "Thick Husk"
    MILL_THIN = "MILL_THIN", "Thin Husk"


# Milling locations are entered as bags + loose qtl; kg is calculated.
MILL_LOCATIONS = {Location.MILL_THICK, Location.MILL_THIN}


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
                condition=models.Q(location__in=["YARD", "LOADING", "MILL_THICK", "MILL_THIN"]),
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
