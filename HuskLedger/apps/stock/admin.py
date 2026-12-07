from django.contrib import admin

from .models import AuditLog, Entry


@admin.register(Entry)
class EntryAdmin(admin.ModelAdmin):
    """Read-only here: edits must go through the API so stock checks and audit run."""

    list_display = ("date", "location", "kind", "bags", "kg", "loose_qtl", "batch_no", "created_by")
    list_filter = ("location", "kind", "date")
    search_fields = ("batch_no", "note")
    date_hierarchy = "date"

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ("at", "action", "entry_id", "user")
    list_filter = ("action",)
    search_fields = ("entry_id",)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
