from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.views import APIView

from apps.accounts.permissions import IsHlAdmin, IsHlUser
from apps.common.exceptions import AppError
from apps.common.responses import success_response

from . import services
from .models import Entry, Location
from .serializers import EntrySerializer

LABELS = dict(Location.choices)


def _entries():
    return Entry.objects.select_related("created_by", "updated_by")


class EntryListCreateView(APIView):
    """
    GET  /entries?date=2026-12-07 | ?month=2026-12  [&location=YARD&kind=IN]
    POST /entries {date, location, kind, bags, kg | loose_qtl, batch_no, note}
    """

    def get(self, request):
        p = request.query_params
        if p.get("month"):
            qs = _entries().filter(date__range=services.parse_month(p["month"]))
        elif p.get("date"):
            qs = _entries().filter(date=services.parse_day(p["date"]))
        else:
            raise AppError("FILTER_REQUIRED", "Pass ?date=YYYY-MM-DD or ?month=YYYY-MM.")
        if p.get("location"):
            qs = qs.filter(location=p["location"].upper())
        if p.get("kind"):
            qs = qs.filter(kind=p["kind"].upper())
        return success_response(EntrySerializer(qs, many=True).data)

    def post(self, request):
        serializer = EntrySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        entry = services.create_entry(serializer.validated_data, request.user)
        return success_response(
            EntrySerializer(_entries().get(pk=entry.pk)).data, message="Entry saved.", status=status.HTTP_201_CREATED
        )


class EntryDetailView(APIView):
    """GET /entries/{id} (anyone)   PATCH, DELETE /entries/{id} (admin only)"""

    def get_permissions(self):
        return [IsHlUser()] if self.request.method == "GET" else [IsHlAdmin()]

    def get(self, request, pk):
        return success_response(EntrySerializer(get_object_or_404(_entries(), pk=pk)).data)

    def patch(self, request, pk):
        entry = get_object_or_404(Entry, pk=pk)
        serializer = EntrySerializer(entry, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        entry = services.update_entry(entry, serializer.validated_data, request.user)
        return success_response(EntrySerializer(_entries().get(pk=entry.pk)).data, message="Entry updated.")

    def delete(self, request, pk):
        services.delete_entry(get_object_or_404(Entry, pk=pk), request.user)
        return success_response(None, message="Entry deleted.")


class TodayView(APIView):
    """GET /stock/today?date=YYYY-MM-DD (default today): opening, in, out, closing per location."""

    def get(self, request):
        day = services.parse_day(request.query_params.get("date"))
        rows = services.summary(day, day)
        locations = [{"location": loc, "label": LABELS[loc], **rows[loc][0]} for loc in services.LOCATIONS]
        total = sum(r["closing"]["kg"] for r in locations)
        return success_response({"date": day, "locations": locations, "total_closing_kg": total})


class LedgerView(APIView):
    """GET /stock/ledger?month=YYYY-MM&location=YARD: one row per day, like the monthly Excel sheet."""

    def get(self, request):
        first, last = services.parse_month(request.query_params.get("month"))
        location = (request.query_params.get("location") or "").upper()
        if location not in LABELS:
            raise AppError("INVALID_LOCATION", f"'location' must be one of {', '.join(LABELS)}.")
        days = services.summary(first, last, [location])[location] if first <= last else []
        return success_response({"month": f"{first:%Y-%m}", "location": location, "label": LABELS[location], "days": days})


class MasterView(APIView):
    """GET /stock/master?month=YYYY-MM: closing kg per location per day + total (the Master report)."""

    def get(self, request):
        first, last = services.parse_month(request.query_params.get("month"))
        rows = services.summary(first, last) if first <= last else {loc: [] for loc in services.LOCATIONS}
        days = []
        for i, base in enumerate(rows[services.LOCATIONS[0]]):
            closing = {loc: rows[loc][i]["closing"]["kg"] for loc in services.LOCATIONS}
            days.append({"date": base["date"], **closing, "total": sum(closing.values())})
        return success_response({"month": f"{first:%Y-%m}", "locations": LABELS, "days": days})
