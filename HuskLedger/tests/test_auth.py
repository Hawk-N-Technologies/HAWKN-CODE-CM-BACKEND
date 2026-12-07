from django.conf import settings
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User

PASSWORD = "a-long-test-password"


class HealthTests(TestCase):
    def test_health_is_public_and_database_ok(self):
        body = APIClient().get("/api/v1/health").json()
        self.assertTrue(body["success"])
        self.assertEqual(body["data"]["database"], "ok")

    def test_unknown_route_is_404(self):
        self.assertEqual(APIClient().get("/api/v1/nope").status_code, 404)


class UserModelTests(TestCase):
    def test_roles(self):
        self.assertEqual(User.objects.create_user("u1", password=PASSWORD).role, User.Role.USER)
        self.assertEqual(User.objects.create_superuser("root", password=PASSWORD).role, User.Role.ADMIN)
        self.assertEqual(User._meta.db_table, "hl_user")


class AuthFlowTests(TestCase):
    def setUp(self):
        cache.clear()  # login throttle counts live in the cache
        self.client = APIClient(enforce_csrf_checks=True)
        User.objects.create_user("clerk", password=PASSWORD)

    def _login(self, password=PASSWORD):
        self.client.get("/api/v1/auth/csrf")
        token = self.client.cookies["hl_csrftoken"].value
        return self.client.post(
            "/api/v1/auth/login", {"username": "clerk", "password": password},
            format="json", HTTP_X_CSRFTOKEN=token,
        )

    def test_me_requires_login_with_401(self):
        r = self.client.get("/api/v1/auth/me")
        self.assertEqual(r.status_code, 401)
        self.assertEqual(r.json()["code"], "NOT_AUTHENTICATED")

    def test_login_me_logout(self):
        r = self._login()
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["data"]["role"], "USER")
        self.assertIn("hl_sessionid", self.client.cookies)
        self.assertEqual(self.client.get("/api/v1/auth/me").json()["data"]["username"], "clerk")

        token = self.client.cookies["hl_csrftoken"].value
        self.assertEqual(self.client.post("/api/v1/auth/logout", HTTP_X_CSRFTOKEN=token).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/auth/me").status_code, 401)

    def test_wrong_password(self):
        r = self._login("wrong-password-123")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["code"], "INVALID_CREDENTIALS")

    def test_inactive_user_cannot_login(self):
        User.objects.filter(username="clerk").update(is_active=False)
        self.assertEqual(self._login().json()["code"], "INVALID_CREDENTIALS")

    def test_login_without_csrf_is_rejected(self):
        r = self.client.post("/api/v1/auth/login", {"username": "clerk", "password": PASSWORD}, format="json")
        self.assertEqual(r.status_code, 403)

    @override_settings(HL_LOGIN_RATE="2/min", REST_FRAMEWORK={**settings.REST_FRAMEWORK, "NUM_PROXIES": 1})
    def test_made_up_forwarded_for_does_not_dodge_the_limit(self):
        # Behind nginx: the browser's own X-Forwarded-For part changes, nginx's last part does not.
        def attempt(fake):
            self.client.get("/api/v1/auth/csrf")
            return self.client.post(
                "/api/v1/auth/login", {"username": "clerk", "password": "wrong-password-1"}, format="json",
                HTTP_X_CSRFTOKEN=self.client.cookies["hl_csrftoken"].value,
                HTTP_X_FORWARDED_FOR=f"{fake}, 10.0.0.9",
            ).status_code
        self.assertEqual([attempt("1.1.1.1"), attempt("2.2.2.2"), attempt("3.3.3.3")], [400, 400, 429])

    @override_settings(HL_LOGIN_RATE="2/min")
    def test_login_is_rate_limited(self):
        self._login("x-wrong-1")
        self._login("x-wrong-2")
        r = self._login()
        self.assertEqual(r.status_code, 429)
        self.assertEqual(r.json()["code"], "TOO_MANY_REQUESTS")
