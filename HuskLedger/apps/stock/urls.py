from django.urls import path

from . import views

app_name = "stock"

urlpatterns = [
    path("config", views.ConfigView.as_view(), name="config"),
    path("entries", views.EntryListCreateView.as_view(), name="entry-list"),
    path("entries/<int:pk>", views.EntryDetailView.as_view(), name="entry-detail"),
    path("stock/today", views.TodayView.as_view(), name="today"),
    path("stock/ledger", views.LedgerView.as_view(), name="ledger"),
    path("stock/master", views.MasterView.as_view(), name="master"),
    path("stock/report-time", views.DailyReportTimeView.as_view(), name="report-time"),
    path("export/month", views.ExportMonthView.as_view(), name="export-month"),
]
