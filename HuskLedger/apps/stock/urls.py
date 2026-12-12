from django.urls import path

from . import views

app_name = "stock"

urlpatterns = [
    path("config", views.ConfigView.as_view(), name="config"),
    path("entries", views.EntryListCreateView.as_view(), name="entry-list"),
    path("entries/<int:pk>", views.EntryDetailView.as_view(), name="entry-detail"),
    path("stock/today", views.TodayView.as_view(), name="today"),
    path("stock/area", views.AreaView.as_view(), name="area"),
    path("stock/report", views.ReportView.as_view(), name="report"),
    path("export", views.ExportView.as_view(), name="export"),
]
