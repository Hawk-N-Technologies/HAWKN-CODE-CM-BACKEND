"""
Create or update a HuskLedger user without hard-coding credentials.

    python manage.py create_hl_user --username admin1 --role ADMIN
    python manage.py create_hl_user --username clerk1 --role USER --first-name Ravi

Password: typed at the prompt (hidden), or from HL_USER_PASSWORD for scripted setups.
"""
import getpass
import os

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

PASSWORD_ENV = "HL_USER_PASSWORD"


class Command(BaseCommand):
    help = "Create (or update with --update) a HuskLedger ADMIN or USER account."

    def add_arguments(self, parser):
        parser.add_argument("--username", required=True)
        parser.add_argument("--role", required=True, choices=["ADMIN", "USER"])
        parser.add_argument("--first-name", default="")
        parser.add_argument("--last-name", default="")
        parser.add_argument("--update", action="store_true", help="Change password/role of an existing user.")

    def _read_password(self, user):
        password = os.environ.get(PASSWORD_ENV)
        source = PASSWORD_ENV if password else "prompt"
        if not password:
            password = getpass.getpass("Password: ")
            if password != getpass.getpass("Password (again): "):
                raise CommandError("Passwords do not match.")
        try:
            validate_password(password, user=user)
        except ValidationError as exc:
            raise CommandError(f"Password rejected ({source}): " + " ".join(exc.messages))
        return password

    @transaction.atomic
    def handle(self, *args, **options):
        User = get_user_model()
        username = options["username"].strip()
        role = options["role"]

        user = User.objects.filter(username=username).first()
        if user and not options["update"]:
            raise CommandError(f"User '{username}' already exists. Use --update to change it.")
        creating = user is None
        user = user or User(username=username)

        user.role = role
        user.is_active = True
        user.is_staff = user.is_superuser = role == "ADMIN"  # admins may use /admin/
        user.first_name = options["first_name"] or user.first_name
        user.last_name = options["last_name"] or user.last_name
        user.set_password(self._read_password(user))
        user.save()

        self.stdout.write(self.style.SUCCESS(f"{'Created' if creating else 'Updated'} {role.lower()} '{username}'."))
