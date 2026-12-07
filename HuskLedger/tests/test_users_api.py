from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User

GOOD = "Husk-ledger-2026"


class UsersApiTests(TestCase):
    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_user("admin1", password=GOOD, role=User.Role.ADMIN)
        self.clerk = User.objects.create_user("clerk1", password=GOOD, role=User.Role.USER)
        self.api = APIClient()
        self.api.force_authenticate(self.admin)

    def login(self, username, password):
        """Real session login (with CSRF), returns the status code."""
        c = APIClient(enforce_csrf_checks=True)
        c.get("/api/v1/auth/csrf")
        r = c.post("/api/v1/auth/login", {"username": username, "password": password}, format="json",
                   HTTP_X_CSRFTOKEN=c.cookies["hl_csrftoken"].value)
        return r.status_code, c

    def test_admin_only(self):
        clerk = APIClient()
        clerk.force_authenticate(self.clerk)
        self.assertEqual(clerk.get("/api/v1/users").status_code, 403)
        self.assertEqual(clerk.post("/api/v1/users", {}, format="json").status_code, 403)
        self.assertEqual(clerk.patch(f"/api/v1/users/{self.clerk.pk}", {"role": "ADMIN"}, format="json").status_code, 403)
        self.assertEqual(APIClient().get("/api/v1/users").status_code, 401)

    def test_list(self):
        rows = self.api.get("/api/v1/users").json()["data"]
        self.assertEqual([(r["username"], r["role"]) for r in rows], [("admin1", "ADMIN"), ("clerk1", "USER")])
        self.assertNotIn("password", rows[0])

    def test_create_user_and_admin(self):
        r = self.api.post("/api/v1/users", {"username": "clerk2", "password": GOOD, "role": "USER",
                                            "first_name": " Ravi ", "last_name": "K"}, format="json")
        self.assertEqual(r.status_code, 201, r.json())
        self.assertEqual(r.json()["data"]["display_name"], "Ravi K")
        u = User.objects.get(username="clerk2")
        self.assertEqual((u.role, u.is_staff, u.is_superuser), ("USER", False, False))
        self.assertEqual(self.login("clerk2", GOOD)[0], 200)

        self.api.post("/api/v1/users", {"username": "boss2", "password": GOOD, "role": "ADMIN"}, format="json")
        b = User.objects.get(username="boss2")
        self.assertEqual((b.role, b.is_staff, b.is_superuser), ("ADMIN", True, True))

    def test_create_validation(self):
        cases = [
            ({"username": "CLERK1", "password": GOOD, "role": "USER"}, "username"),  # taken, any case
            ({"username": "ab", "password": GOOD, "role": "USER"}, "username"),
            ({"username": "bad name", "password": GOOD, "role": "USER"}, "username"),
            ({"username": "clerk3", "password": "short", "role": "USER"}, "password"),
            ({"username": "clerk3", "password": "1234567890123", "role": "USER"}, "password"),
            ({"username": "clerk3", "password": GOOD, "role": "ENTRY"}, "role"),
        ]
        for data, field in cases:
            with self.subTest(data=data):
                r = self.api.post("/api/v1/users", data, format="json")
                self.assertEqual(r.status_code, 400)
                self.assertIn(field, [e["field"] for e in r.json()["errors"]])
        self.assertEqual(User.objects.count(), 2)

    def test_deactivate_blocks_login_and_reactivate(self):
        r = self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"is_active": False}, format="json")
        self.assertFalse(r.json()["data"]["is_active"])
        self.assertEqual(self.login("clerk1", GOOD)[0], 400)
        self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"is_active": True}, format="json")
        self.assertEqual(self.login("clerk1", GOOD)[0], 200)

    def test_deactivate_ends_existing_session(self):
        status, session = self.login("clerk1", GOOD)
        self.assertEqual(session.get("/api/v1/auth/me").status_code, 200)
        self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"is_active": False}, format="json")
        self.assertEqual(session.get("/api/v1/auth/me").status_code, 401)

    def test_role_change(self):
        self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"role": "ADMIN"}, format="json")
        self.clerk.refresh_from_db()
        self.assertEqual((self.clerk.role, self.clerk.is_staff, self.clerk.is_superuser), ("ADMIN", True, True))
        self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"role": "USER"}, format="json")
        self.clerk.refresh_from_db()
        self.assertEqual((self.clerk.role, self.clerk.is_staff, self.clerk.is_superuser), ("USER", False, False))

    def test_cannot_lock_yourself_out(self):
        for body in ({"is_active": False}, {"role": "USER"}):
            r = self.api.patch(f"/api/v1/users/{self.admin.pk}", body, format="json")
            self.assertEqual(r.status_code, 409)
            self.assertEqual(r.json()["code"], "CANNOT_CHANGE_SELF")
        self.admin.refresh_from_db()
        self.assertEqual((self.admin.role, self.admin.is_active), ("ADMIN", True))

    def test_reset_password(self):
        status, old_session = self.login("clerk1", GOOD)
        r = self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"password": "New-husk-pass-99"}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.login("clerk1", GOOD)[0], 400)
        self.assertEqual(self.login("clerk1", "New-husk-pass-99")[0], 200)
        self.assertEqual(old_session.get("/api/v1/auth/me").status_code, 401)  # old session ended

    def test_weak_reset_password_changes_nothing(self):
        r = self.api.patch(f"/api/v1/users/{self.clerk.pk}", {"password": "clerk1", "first_name": "X"}, format="json")
        self.assertEqual(r.status_code, 400)
        self.clerk.refresh_from_db()
        self.assertEqual(self.clerk.first_name, "")
        self.assertEqual(self.login("clerk1", GOOD)[0], 200)

    def test_own_password_change_keeps_you_signed_in(self):
        status, session = self.login("admin1", GOOD)
        token = session.cookies["hl_csrftoken"].value
        r = session.patch(f"/api/v1/users/{self.admin.pk}", {"password": "Admin-new-pass-77"}, format="json",
                          HTTP_X_CSRFTOKEN=token)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(session.get("/api/v1/auth/me").status_code, 200)

    def test_unknown_user_404(self):
        self.assertEqual(self.api.patch("/api/v1/users/999", {"first_name": "x"}, format="json").status_code, 404)
