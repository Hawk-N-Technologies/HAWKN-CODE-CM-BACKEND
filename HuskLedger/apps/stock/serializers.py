from decimal import Decimal

from django.conf import settings
from django.utils import timezone
from rest_framework import serializers

from . import calc
from .models import MILL_LOCATIONS, Entry


class EntrySerializer(serializers.ModelSerializer):
    """
    Yard / Loading Point: send bags + kg.
    Thick / Thin husk:    send bags + loose_qtl (+ batch_no for In); kg is calculated.
    """

    bags = serializers.IntegerField(min_value=0, max_value=100_000, default=0)
    kg = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"), required=False)
    loose_qtl = serializers.DecimalField(
        max_digits=8, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True
    )
    created_by = serializers.SlugRelatedField(slug_field="username", read_only=True)
    updated_by = serializers.SlugRelatedField(slug_field="username", read_only=True)

    class Meta:
        model = Entry
        fields = [
            "id", "date", "location", "kind", "bags", "kg", "loose_qtl", "batch_no", "note",
            "created_by", "updated_by", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_date(self, value):
        if value > timezone.localdate():
            raise serializers.ValidationError("Date cannot be in the future.")
        return value

    def validate(self, attrs):
        current = lambda f, default=None: attrs.get(f, getattr(self.instance, f, default))  # noqa: E731
        location, kind = current("location"), current("kind")
        bags = current("bags", 0) or 0
        batch_no = (current("batch_no", "") or "").strip()
        attrs["batch_no"] = batch_no

        if location in MILL_LOCATIONS:
            if "kg" in attrs:
                raise serializers.ValidationError({"kg": "Calculated from bags and loose qtl for thick/thin husk."})
            loose = current("loose_qtl") or Decimal("0")
            if bags == 0 and loose == 0:
                raise serializers.ValidationError({"bags": "Enter bags or loose qtl."})
            if kind == Entry.Kind.IN and not batch_no:
                raise serializers.ValidationError({"batch_no": "Batch number is required for milling In."})
            # Recalculate only when the inputs change, so a later bag-weight setting never rewrites old stock.
            if self.instance is None or attrs.keys() & {"bags", "loose_qtl", "location"}:
                attrs["loose_qtl"] = loose
                attrs["kg"] = calc.mill_kg(bags, loose, Decimal(settings.HL_MILL_BAG_QTL))
        else:
            if attrs.get("loose_qtl"):
                raise serializers.ValidationError({"loose_qtl": "Only for thick/thin husk."})
            if batch_no:
                raise serializers.ValidationError({"batch_no": "Only for thick/thin husk."})
            was_mill = self.instance is not None and self.instance.location in MILL_LOCATIONS
            if "kg" not in attrs and (self.instance is None or was_mill):
                raise serializers.ValidationError({"kg": "Enter the weight in kg."})
            attrs["loose_qtl"] = None
        return attrs
