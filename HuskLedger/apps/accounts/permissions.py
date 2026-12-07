from rest_framework.permissions import BasePermission


def _active(user) -> bool:
    return bool(user and user.is_authenticated and user.is_active)


class IsHlUser(BasePermission):
    """Any active HuskLedger account (Admin or User). The API default."""

    message = "You do not have access to HuskLedger."

    def has_permission(self, request, view):
        return _active(request.user)


class IsHlAdmin(BasePermission):
    message = "Only an admin can do this."

    def has_permission(self, request, view):
        return _active(request.user) and request.user.is_hl_admin
