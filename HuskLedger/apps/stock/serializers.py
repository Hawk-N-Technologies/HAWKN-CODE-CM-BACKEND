from decimal import Decimal

from django.conf import settings
from django.utils import timezone
from rest_framework import serializers

from . import calc
from .models import MILL_LOCATIONS, Entry, Location

# What each location may record (P8). Husk Loading Area In is never typed: it is Yard Out + New Milling Out.
ALLOWED_KINDS = {
    Location.YARD: {Entry.Kind.IN, Entry.Kind.OUT},
    Location.MILL_THICK: {Entry.Kind.IN},
    Location.MILL_THIN: {Entry.Kind.IN},
    Location.MILL: {Entry.Kind.OUT},
    Location.LOADING: {Entry.Kind.OUT},
}
KIND_ERRORS = {
    Location.MILL_THICK: "Thick husk is entered as Produced (In). New Milling Out is one total for thick + thin.",
    Location.MILL_THIN: "Thin husk is entered as Produced (In). New Milling Out is one total for thick + thin.",
    Location.MILL: "New Milling Out only. Production is entered as Thick or Thin husk.",
    Location.LOADING: "Husk Loading Area In is filled automatically from Yard and New Milling Out. Enter Consumption only.",
}


class EntrySerializer(serializers.ModelSerializer):
    """
    Yard (In / Out), New Milling Out, Husk Loading Area Consumption:
        bags + weight as `kg` OR `qtl` (qtl is turned into kg on the server, exactly).
    Thick / Thin husk (Produced):
        bags + loose_qtl + batch_no; kg is calculated.
    """

    bags = serializers.IntegerField(min_value=0, max_value=100_000, default=0)
    kg = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"), required=False)
    qtl = serializers.DecimalField(
        max_digits=12, decimal_places=4, min_value=Decimal("0.0001"), max_value=Decimal("99999999"),
        required=False, write_only=True,
    )
    loose_qtl = serializers.DecimalField(
        max_digits=8, decimal_places=2, min_value=Decimal("0"), required=False, allow_null=True
    )
    created_by = serializers.SlugRelatedField(slug_field="username", read_only=True)
    updated_by = serializers.SlugRelatedField(slug_field="username", read_only=True)

    class Meta:
        model = Entry
        fields = [
            "id", "date", "location", "kind", "bags", "kg", "qtl", "loose_qtl", "batch_no", "note",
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

        # Type rules are checked for new entries and when the location or type changes,
        # so entries saved before P8 can still get a note or date fix.
        if (self.instance is None or attrs.keys() & {"location", "kind"}) and kind not in ALLOWED_KINDS[location]:
            raise serializers.ValidationError({"kind": KIND_ERRORS[location]})

        if "kg" in attrs and "qtl" in attrs:
            raise serializers.ValidationError({"qtl": "Enter the weight in kg or in qtl, not both."})
        if "qtl" in attrs:
            attrs["kg"] = calc.qtl_to_kg(attrs.pop("qtl"))  # exact decimal maths

        if location in MILL_LOCATIONS:
            if "kg" in attrs:
                raise serializers.ValidationError({"kg": "Calculated from bags and loose qtl for thick/thin husk."})
            loose = current("loose_qtl") or Decimal("0")
            if bags == 0 and loose == 0:
                raise serializers.ValidationError({"bags": "Enter bags or loose qtl."})
            if kind == Entry.Kind.IN and not batch_no:
                raise serializers.ValidationError({"batch_no": "Batch number is required for milling production."})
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
                raise serializers.ValidationError({"kg": "Enter the weight in kg or qtl."})
            attrs["loose_qtl"] = None
        return attrs
