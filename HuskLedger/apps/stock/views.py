from django.conf import settings
from django.db.models import Q
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.views import APIView

from apps.accounts.permissions import IsHlUser
from apps.common.exceptions import AppError
from apps.common.responses import success_response

from . import calc, services
from .export import build_workbook
from .models import AREA_LOCATIONS, Entry
from .serializers import EntrySerializer


def _entries():
    return Entry.objects.select_related("created_by", "updated_by")


class ConfigView(APIView):
    """GET /config - settings the screens need: the milling bag weight for the live qtl preview."""

    def get(self, request):
        return success_response({"mill_bag_qtl": float(settings.HL_MILL_BAG_QTL)})


class EntryListCreateView(APIView):
    """
    GET  /entries?date=2026-12-07 | ?from=2026-12-01&to=2026-12-10  [&area=YARD|MILL|LOADING &location= &kind=]
    POST /entries {date, location, kind, bags, kg | qtl | loose_qtl, batch_no, note}
    """

    def get(self, request):
        p = request.query_params
        if p.get("date"):
            qs = _entries().filter(date=services.parse_day(p["date"]))
        elif p.get("to") or p.get("from"):
            qs = _entries().filter(date__range=services.parse_range(p.get("from"), p.get("to")))
        else:
            raise AppError("FILTER_REQUIRED", "Pass ?date=YYYY-MM-DD or ?to=YYYY-MM-DD (from is optional).")
        if p.get("area"):
            area = services.parse_areas(p["area"])
            if len(area) != 1:
                raise AppError("INVALID_AREA", "Pass one area.")
            qs = qs.filter(_area_q(area[0]))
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


def _range(request):
    return services.parse_range(request.query_params.get("from"), request.query_params.get("to"))


def _area_q(area):
    """Entries shown on an area's page. The Husk Loading Area also lists the Yard / New Milling Out
    entries that fill its In automatically (P9), so every number in its table has its entry."""
    q = Q(location__in=AREA_LOCATIONS[area])
    if area == "LOADING":
        for location, kind in calc.PARTS["LOADING"]["from_yard"] + calc.PARTS["LOADING"]["from_mill"]:
            q |= Q(location=location, kind=kind)
    return q


class TodayView(APIView):
    """GET /stock/today?date=YYYY-MM-DD (default today): each area's opening, in, out, closing that day."""

    def get(self, request):
        day = services.parse_day(request.query_params.get("date"))
        rows = services.all_area_rows(day, day)
        areas = [{"area": area, "label": calc.AREA_LABELS[area], **rows[area][0]} for area in calc.AREAS]
        total = calc.combine([a["closing"] for a in areas])
        return success_response({"date": day, "areas": areas, "total_closing": total})


class AreaView(APIView):
    """GET /stock/area?area=YARD|MILL|LOADING&from=&to= : one row per day, like the Excel sheet."""

    def get(self, request):
        area = services.parse_areas(request.query_params.get("area"))
        if len(area) != 1:
            raise AppError("INVALID_AREA", "Pass one area: YARD, MILL or LOADING.")
        start, end = _range(request)
        return success_response({
            "area": area[0], "label": calc.AREA_LABELS[area[0]], "from": start, "to": end,
            "days": services.area_rows(area[0], start, end),
        })


class ReportView(APIView):
    """GET /stock/report?areas=YARD,MILL,LOADING&from=&to= : closing stock per area per day (+ combined)."""

    def get(self, request):
        areas = services.parse_areas(request.query_params.get("areas"))
        start, end = _range(request)
        return success_response({
            "areas": areas, "labels": {a: calc.AREA_LABELS[a] for a in areas}, "from": start, "to": end,
            "days": services.report_days(areas, start, end) if start <= end else [],
        })


XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class ExportView(APIView):
    """GET /export?from=&to= -> HuskLedger_<from>_to_<to>.xlsx (3 area sheets, Report, Entries)."""

    def get(self, request):
        start, end = _range(request)
        if start > end:
            raise AppError("RANGE_NOT_STARTED", "That period has not started yet.")
        entries = [
            {
                "id": e.pk, "date": e.date, "location": e.location, "kind": e.kind, "bags": e.bags, "kg": e.kg,
                "loose_qtl": e.loose_qtl, "batch_no": e.batch_no, "note": e.note,
                "created_by": e.created_by.username, "updated_by": e.updated_by.username if e.updated_by else "",
            }
            for e in _entries().filter(date__range=(start, end)).order_by("date", "id")
        ]
        rows = services.all_area_rows(start, end)
        rows["MILL"] = services.area_rows("MILL", start, end)  # with loose qtl per type
        content = build_workbook(start, end, rows, entries)
        response = HttpResponse(content, content_type=XLSX)
        response["Content-Disposition"] = f'attachment; filename="HuskLedger_{start:%Y-%m-%d}_to_{end:%Y-%m-%d}.xlsx"'
        response["Cache-Control"] = "no-store"
        return response
