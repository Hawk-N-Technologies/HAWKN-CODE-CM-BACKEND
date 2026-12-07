"""Custom user model, set before the first migration (very hard to change later)."""
from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    class Role(models.TextChoices):
        ADMIN = "ADMIN", "Admin"
        USER = "USER", "User"

    role = models.CharField(max_length=16, choices=Role.choices, default=Role.USER, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "hl_user"
        ordering = ["username"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(role__in=["ADMIN", "USER"]),
                name="hl_user_role_valid",
            ),
        ]

    def save(self, *args, **kwargs):
        # A Django superuser is always a HuskLedger admin.
        if self.is_superuser:
            self.role = self.Role.ADMIN
        super().save(*args, **kwargs)

    @property
    def is_hl_admin(self) -> bool:
        return self.is_active and self.role == self.Role.ADMIN

    def __str__(self) -> str:
        return f"{self.username} ({self.get_role_display()})"
