from datetime import time

from django.conf import settings
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.views import APIView

from apps.accounts.permissions import IsHlUser
from apps.common.exceptions import AppError
from apps.common.responses import success_response

from . import services
from .export import build_month_workbook
from .models import DailyReportTime, Entry, Location
from .serializers import EntrySerializer

LABELS = dict(Location.choices)


def _entries():
    return Entry.objects.select_related("created_by", "updated_by")


class ConfigView(APIView):
    """GET /config - settings the screens need: the milling bag weight for the live qtl preview."""

    def get(self, request):
        return success_response({"mill_bag_qtl": float(settings.HL_MILL_BAG_QTL)})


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
    """GET /entries/{id} (anyone)   PATCH, DELETE /entries/{id} (any active HuskLedger user)"""

    def get_permissions(self):
        return [IsHlUser()]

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
        report_times = {
            item.report_date: item.report_time.strftime("%H:%M")
            for item in DailyReportTime.objects.filter(report_date__range=(first, last))
        }
        days = []
        for i, base in enumerate(rows[services.LOCATIONS[0]]):
            closing = {loc: rows[loc][i]["closing"]["kg"] for loc in services.LOCATIONS}
            days.append({
                "date": base["date"], "time": report_times.get(base["date"], "18:00"),
                **closing, "total": sum(closing.values()),
            })
        return success_response({"month": f"{first:%Y-%m}", "locations": LABELS, "days": days})


class DailyReportTimeView(APIView):
    """GET/PUT /stock/report-time?date=YYYY-MM-DD for the Master report row."""

    def get(self, request):
        day = services.parse_day(request.query_params.get("date"))
        record = DailyReportTime.objects.filter(report_date=day).first()
        return success_response({
            "date": day,
            "time": record.report_time.strftime("%H:%M") if record else "18:00",
        })

    def put(self, request):
        day = services.parse_day(request.data.get("date"))
        value = request.data.get("time")
        try:
            parsed = time.fromisoformat(value)
        except (TypeError, ValueError):
            raise AppError("INVALID_TIME", "Time must be entered in HH:MM format.")
        if day > timezone.localdate():
            raise AppError("INVALID_DATE", "Report date cannot be in the future.")
        record, _ = DailyReportTime.objects.update_or_create(
            report_date=day,
            defaults={"report_time": parsed, "updated_by": request.user},
        )
        return success_response({
            "date": record.report_date,
            "time": record.report_time.strftime("%H:%M"),
        }, message="Report time saved.")


XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class ExportMonthView(APIView):
    """GET /export/month?month=YYYY-MM -> HuskLedger_YYYY-MM.xlsx (Master, 4 location sheets, Entries)."""

    def get(self, request):
        first, last = services.parse_month(request.query_params.get("month"))
        if first > last:
            raise AppError("MONTH_NOT_STARTED", "That month has not started yet.")
        entries = [
            {
                "id": e.pk, "date": e.date, "location": e.location, "kind": e.kind, "bags": e.bags, "kg": e.kg,
                "loose_qtl": e.loose_qtl, "batch_no": e.batch_no, "note": e.note,
                "created_by": e.created_by.username, "updated_by": e.updated_by.username if e.updated_by else "",
            }
            for e in _entries().filter(date__range=(first, last)).order_by("date", "id")
        ]
        report_times = {
            item.report_date: item.report_time.strftime("%H:%M")
            for item in DailyReportTime.objects.filter(report_date__range=(first, last))
        }
        content = build_month_workbook(first, services.summary(first, last), entries, report_times)
        response = HttpResponse(content, content_type=XLSX)
        response["Content-Disposition"] = f'attachment; filename="HuskLedger_{first:%Y-%m}.xlsx"'
        response["Cache-Control"] = "no-store"
        return response
