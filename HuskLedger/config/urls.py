from django.contrib import admin
from django.urls import include, path

admin.site.site_header = "HuskLedger: Admin"
admin.site.site_title = "HuskLedger"
admin.site.index_title = "Administration"

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/v1/", include("apps.common.urls")),
    path("api/v1/", include("apps.accounts.urls")),
    path("api/v1/", include("apps.stock.urls")),
]
