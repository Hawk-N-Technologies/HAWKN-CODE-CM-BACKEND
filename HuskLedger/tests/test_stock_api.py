from calendar import monthrange
from datetime import date, timedelta

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.stock.models import AuditLog, Entry

TODAY = timezone.localdate()
YESTERDAY = TODAY - timedelta(days=1)


class StockApiTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user("boss", password="x", role=User.Role.ADMIN)
        self.clerk = User.objects.create_user("clerk", password="x", role=User.Role.USER)
        self.api = APIClient()
        self.api.force_authenticate(self.clerk)

    def post(self, **data):
        data.setdefault("date", YESTERDAY.isoformat())
        return self.api.post("/api/v1/entries", data, format="json")

    def as_admin(self):
        c = APIClient()
        c.force_authenticate(self.admin)
        return c

    # --- create -----------------------------------------------------------
    def test_yard_in(self):
        r = self.post(location="YARD", kind="IN", bags=370, kg="22892.90")
        self.assertEqual(r.status_code, 201, r.json())
        body = r.json()["data"]
        self.assertEqual(body["kg"], 22892.9)
        self.assertEqual(body["created_by"], "clerk")
        self.assertEqual(AuditLog.objects.get().action, "CREATE")

    def test_mill_kg_is_calculated(self):
        r = self.post(location="MILL_THICK", kind="IN", bags=22, loose_qtl="0.13", batch_no="B 2238")
        self.assertEqual(r.status_code, 201, r.json())
        self.assertEqual(r.json()["data"]["kg"], 783.0)

    @override_settings(HL_MILL_BAG_QTL="0.40")
    def test_bag_weight_comes_from_settings(self):
        r = self.post(location="MILL_THIN", kind="IN", bags=10, batch_no="B1")
        self.assertEqual(r.json()["data"]["kg"], 400.0)

    def test_validation(self):
        cases = [
            ({"location": "YARD", "kind": "IN", "bags": 1}, "kg"),
            ({"location": "MILL_THICK", "kind": "IN", "bags": 1, "kg": "35", "batch_no": "B"}, "kg"),
            ({"location": "MILL_THICK", "kind": "IN", "bags": 1}, "batch_no"),
            ({"location": "MILL_THIN", "kind": "IN", "batch_no": "B"}, "bags"),
            ({"location": "YARD", "kind": "IN", "kg": "5", "loose_qtl": "0.2"}, "loose_qtl"),
            ({"location": "YARD", "kind": "IN", "kg": "0"}, "kg"),
            ({"location": "GARAGE", "kind": "IN", "kg": "5"}, "location"),
            ({"location": "YARD", "kind": "IN", "kg": "5", "date": (TODAY + timedelta(days=1)).isoformat()}, "date"),
        ]
        for data, field in cases:
            with self.subTest(data=data):
                r = self.post(**data)
                self.assertEqual(r.status_code, 400)
                self.assertIn(field, [e["field"] for e in r.json()["errors"]])
        self.assertFalse(Entry.objects.exists())

    def test_out_cannot_exceed_stock(self):
        self.post(location="LOADING", kind="IN", bags=10, kg="350")
        r = self.post(location="LOADING", kind="OUT", bags=10, kg="350.01")
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")
        self.assertEqual(Entry.objects.count(), 1)  # rolled back
        self.assertEqual(self.post(location="LOADING", kind="OUT", bags=10, kg="350").status_code, 201)

    def test_backdated_out_checks_later_days(self):
        self.post(location="YARD", kind="IN", bags=5, kg="100", date=(TODAY - timedelta(days=3)).isoformat())
        self.post(location="YARD", kind="OUT", bags=5, kg="100", date=YESTERDAY.isoformat())
        r = self.post(location="YARD", kind="OUT", bags=1, kg="10", date=(TODAY - timedelta(days=2)).isoformat())
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")

    # --- edit / delete ----------------------------------------------------
    def test_clerk_can_edit_and_delete_entries(self):
        pk = self.post(location="YARD", kind="IN", bags=1, kg="10").json()["data"]["id"]
        updated = self.api.patch(f"/api/v1/entries/{pk}", {"kg": "11"}, format="json")
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["data"]["kg"], 11)
        self.assertEqual(self.api.delete(f"/api/v1/entries/{pk}").status_code, 200)

    def test_admin_edit_and_delete_are_audited(self):
        pk = self.post(location="YARD", kind="IN", bags=1, kg="10").json()["data"]["id"]
        admin = self.as_admin()
        r = admin.patch(f"/api/v1/entries/{pk}", {"kg": "12.5"}, format="json")
        self.assertEqual(r.json()["data"]["kg"], 12.5)
        self.assertEqual(r.json()["data"]["updated_by"], "boss")
        self.assertEqual(admin.delete(f"/api/v1/entries/{pk}").status_code, 200)
        self.assertEqual(list(AuditLog.objects.order_by("id").values_list("action", flat=True)), ["CREATE", "UPDATE", "DELETE"])
        self.assertEqual(AuditLog.objects.get(action="UPDATE").before["kg"], "10.00")

    def test_deleting_an_in_that_later_outs_need_is_blocked(self):
        pk = self.post(location="YARD", kind="IN", bags=1, kg="10").json()["data"]["id"]
        self.post(location="YARD", kind="OUT", bags=1, kg="10")
        r = self.as_admin().delete(f"/api/v1/entries/{pk}")
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")
        self.assertTrue(Entry.objects.filter(pk=pk).exists())

    def test_note_edit_keeps_old_mill_weight(self):
        pk = self.post(location="MILL_THIN", kind="IN", bags=10, batch_no="B1").json()["data"]["id"]
        with self.settings(HL_MILL_BAG_QTL="0.50"):
            r = self.as_admin().patch(f"/api/v1/entries/{pk}", {"note": "checked"}, format="json")
        self.assertEqual(r.json()["data"]["kg"], 350.0)

    # --- reports ----------------------------------------------------------
    def test_today_ledger_master(self):
        two_ago = TODAY - timedelta(days=2)
        self.post(location="YARD", kind="IN", bags=370, kg="22892.90", date=two_ago.isoformat())
        self.post(location="YARD", kind="OUT", bags=70, kg="4000", date=YESTERDAY.isoformat())
        self.post(location="MILL_THICK", kind="IN", bags=22, loose_qtl="0.13", batch_no="B 2238", date=YESTERDAY.isoformat())

        today = self.api.get(f"/api/v1/stock/today?date={YESTERDAY}").json()["data"]
        yard = next(r for r in today["locations"] if r["location"] == "YARD")
        self.assertEqual(yard["opening"], {"bags": 370, "kg": 22892.9})
        self.assertEqual(yard["out"], {"bags": 70, "kg": 4000.0})
        self.assertEqual(yard["closing"], {"bags": 300, "kg": 18892.9})
        self.assertAlmostEqual(today["total_closing_kg"], 19675.9)

        month = f"{YESTERDAY:%Y-%m}"
        ledger = self.api.get(f"/api/v1/stock/ledger?month={month}&location=yard").json()["data"]
        month_end = date(YESTERDAY.year, YESTERDAY.month, monthrange(YESTERDAY.year, YESTERDAY.month)[1])
        self.assertEqual(ledger["days"][0]["date"], YESTERDAY.replace(day=1).isoformat())
        self.assertEqual(ledger["days"][-1]["date"], min(month_end, TODAY).isoformat())  # no future days

        master = self.api.get(f"/api/v1/stock/master?month={month}").json()["data"]
        row = next(d for d in master["days"] if d["date"] == YESTERDAY.isoformat())
        self.assertEqual(row["YARD"], 18892.9)
        self.assertEqual(row["MILL_THICK"], 783.0)
        self.assertAlmostEqual(row["total"], 19675.9)

    def test_report_params(self):
        self.assertEqual(self.api.get("/api/v1/stock/master?month=2026-13").json()["code"], "INVALID_MONTH")
        self.assertEqual(self.api.get("/api/v1/stock/ledger?month=2026-12&location=X").json()["code"], "INVALID_LOCATION")
        self.assertEqual(self.api.get("/api/v1/entries").json()["code"], "FILTER_REQUIRED")
        self.assertEqual(self.api.get("/api/v1/stock/today?date=7.12.26").json()["code"], "INVALID_DATE")

    def test_entries_list_filters(self):
        self.post(location="YARD", kind="IN", bags=1, kg="10")
        self.post(location="LOADING", kind="IN", bags=1, kg="10")
        r = self.api.get(f"/api/v1/entries?date={YESTERDAY}&location=yard").json()["data"]
        self.assertEqual([e["location"] for e in r], ["YARD"])

    def test_master_report_time_can_be_customized(self):
        day = YESTERDAY.isoformat()
        saved = self.api.put("/api/v1/stock/report-time", {"date": day, "time": "14:35"}, format="json")
        self.assertEqual(saved.status_code, 200, saved.json())
        master = self.api.get(f"/api/v1/stock/master?month={YESTERDAY:%Y-%m}").json()["data"]
        row = next(item for item in master["days"] if item["date"] == day)
        self.assertEqual(row["time"], "14:35")

    def test_invalid_master_report_time_rejected(self):
        response = self.api.put("/api/v1/stock/report-time", {"date": YESTERDAY.isoformat(), "time": "25:99"}, format="json")
        self.assertEqual(response.status_code, 400)

    def test_custom_master_time_is_in_excel_export(self):
        day = YESTERDAY.isoformat()
        self.api.put("/api/v1/stock/report-time", {"date": day, "time": "14:35"}, format="json")
        from io import BytesIO
        from openpyxl import load_workbook

        response = self.api.get(f"/api/v1/export/month?month={YESTERDAY:%Y-%m}")
        workbook = load_workbook(BytesIO(response.content))
        row = next(item for item in workbook["Master"].iter_rows(min_row=5, values_only=True) if item[0].date() == YESTERDAY)
        self.assertEqual(row[1], "14:35")

    def test_login_required(self):
        self.assertEqual(APIClient().get("/api/v1/stock/today").status_code, 401)
        self.assertEqual(APIClient().get("/api/v1/config").status_code, 401)

    @override_settings(HL_MILL_BAG_QTL="0.40")
    def test_config_gives_bag_weight(self):
        self.assertEqual(self.api.get("/api/v1/config").json()["data"], {"mill_bag_qtl": 0.4})


class ExportApiTests(TestCase):
    def setUp(self):
        self.clerk = User.objects.create_user("clerk", password="x", role=User.Role.USER)
        self.api = APIClient()
        self.api.force_authenticate(self.clerk)

    def test_month_workbook(self):
        from io import BytesIO

        from openpyxl import load_workbook

        self.api.post("/api/v1/entries", {"date": YESTERDAY.isoformat(), "location": "YARD", "kind": "IN",
                                          "bags": 370, "kg": "22892.90", "note": "=1+1"}, format="json")
        r = self.api.get(f"/api/v1/export/month?month={YESTERDAY:%Y-%m}")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.assertEqual(r["Content-Disposition"], f'attachment; filename="HuskLedger_{YESTERDAY:%Y-%m}.xlsx"')
        self.assertEqual(r["Cache-Control"], "no-store")
        wb = load_workbook(BytesIO(r.content))
        self.assertEqual(wb.sheetnames, ["Master", "Yard", "Loading Point", "Thick Husk", "Thin Husk", "Entries"])
        row = next(row for row in wb["Master"].iter_rows(min_row=5, values_only=True) if row[0].date() == YESTERDAY)
        self.assertEqual(row[1], "18:00")
        self.assertEqual(row[2], 22892.9)
        self.assertEqual(wb["Entries"]["I4"].value, "'=1+1")

    def test_bad_and_future_month(self):
        self.assertEqual(self.api.get("/api/v1/export/month?month=2026-13").json()["code"], "INVALID_MONTH")
        nxt = (TODAY.replace(day=28) + timedelta(days=5)).strftime("%Y-%m")
        self.assertEqual(self.api.get(f"/api/v1/export/month?month={nxt}").json()["code"], "MONTH_NOT_STARTED")

    def test_login_required(self):
        self.assertEqual(APIClient().get("/api/v1/export/month?month=2026-12").status_code, 401)
