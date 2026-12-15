from datetime import timedelta

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.stock.models import AuditLog, Entry

TODAY = timezone.localdate()
YESTERDAY = TODAY - timedelta(days=1)
TWO_AGO = TODAY - timedelta(days=2)


def fields(response):
    return [e["field"] for e in response.json().get("errors", [])]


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
        self.assertNotIn("qtl", body)
        self.assertEqual(body["created_by"], "clerk")
        self.assertEqual(AuditLog.objects.get().action, "CREATE")

    def test_weight_in_qtl_is_converted_to_kg_exactly(self):
        self.post(location="YARD", kind="IN", bags=10, qtl="10.8")
        self.assertEqual(str(Entry.objects.get().kg), "1080.00")
        r = self.post(location="YARD", kind="OUT", bags=1, qtl="0.0001")
        self.assertEqual(r.json()["data"]["kg"], 0.01)
        both = self.post(location="YARD", kind="IN", bags=1, kg="5", qtl="0.05")
        self.assertEqual(both.status_code, 400)
        self.assertIn("qtl", fields(both))

    def test_mill_production_kg_is_calculated(self):
        r = self.post(location="MILL_THICK", kind="IN", bags=22, loose_qtl="0.13", batch_no="B 2238")
        self.assertEqual(r.status_code, 201, r.json())
        self.assertEqual(r.json()["data"]["kg"], 783.0)

    @override_settings(HL_MILL_BAG_QTL="0.40")
    def test_bag_weight_comes_from_settings(self):
        r = self.post(location="MILL_THIN", kind="IN", bags=10, batch_no="B1")
        self.assertEqual(r.json()["data"]["kg"], 400.0)

    def test_what_each_location_may_record(self):
        cases = [
            ({"location": "LOADING", "kind": "IN", "kg": "5"}, "kind"),           # automatic now
            ({"location": "MILL", "kind": "IN", "kg": "5"}, "kind"),              # production is per type
            ({"location": "MILL_THICK", "kind": "OUT", "bags": 1, "batch_no": "B"}, "kind"),  # Out is one total
            ({"location": "MILL_THIN", "kind": "OUT", "bags": 1, "batch_no": "B"}, "kind"),
            ({"location": "YARD", "kind": "IN", "bags": 1}, "kg"),
            ({"location": "MILL", "kind": "OUT", "bags": 1}, "kg"),
            ({"location": "LOADING", "kind": "OUT", "bags": 1}, "kg"),
            ({"location": "MILL_THICK", "kind": "IN", "bags": 1, "kg": "35", "batch_no": "B"}, "kg"),
            ({"location": "MILL_THICK", "kind": "IN", "bags": 1}, "batch_no"),
            ({"location": "MILL_THIN", "kind": "IN", "batch_no": "B"}, "bags"),
            ({"location": "YARD", "kind": "IN", "kg": "5", "loose_qtl": "0.2"}, "loose_qtl"),
            ({"location": "MILL", "kind": "OUT", "kg": "5", "batch_no": "B"}, "batch_no"),
            ({"location": "YARD", "kind": "IN", "kg": "0"}, "kg"),
            ({"location": "YARD", "kind": "IN", "qtl": "0"}, "qtl"),
            ({"location": "YARD", "kind": "IN", "qtl": "1.00001"}, "qtl"),
            ({"location": "GARAGE", "kind": "IN", "kg": "5"}, "location"),
            ({"location": "YARD", "kind": "IN", "kg": "5", "date": (TODAY + timedelta(days=1)).isoformat()}, "date"),
        ]
        for data, field in cases:
            with self.subTest(data=data):
                r = self.post(**data)
                self.assertEqual(r.status_code, 400)
                self.assertIn(field, fields(r))
        self.assertFalse(Entry.objects.exists())

    # --- automatic Husk Loading Area In (client example) --------------------
    def stock_up(self):
        self.post(location="YARD", kind="IN", bags=200, kg="7000", date=TWO_AGO.isoformat())
        self.post(location="MILL_THICK", kind="IN", bags=22, loose_qtl="0.13", batch_no="B 1", date=TWO_AGO.isoformat())
        self.post(location="MILL_THIN", kind="IN", bags=8, loose_qtl="0.26", batch_no="B 1", date=TWO_AGO.isoformat())

    def area(self, area, **params):
        params.setdefault("to", YESTERDAY.isoformat())
        params.setdefault("from", TWO_AGO.isoformat())
        r = self.api.get("/api/v1/stock/area", {"area": area, **params})
        self.assertEqual(r.status_code, 200, r.json())
        return r.json()["data"]

    def test_yard_and_milling_out_fill_loading_in(self):
        self.stock_up()
        self.assertEqual(self.post(location="YARD", kind="OUT", bags=145, kg="5000").status_code, 201)
        self.assertEqual(self.post(location="MILL", kind="OUT", bags=5, kg="215").status_code, 201)

        loading = self.area("LOADING")["days"][-1]
        self.assertEqual(loading["date"], YESTERDAY.isoformat())
        self.assertEqual(loading["from_yard"], {"bags": 145, "kg": 5000.0})
        self.assertEqual(loading["from_mill"], {"bags": 5, "kg": 215.0})
        self.assertEqual(loading["in"], {"bags": 150, "kg": 5215.0})
        self.assertEqual(loading["closing"], {"bags": 150, "kg": 5215.0})

        mill = self.area("MILL")["days"]
        self.assertEqual(mill[0]["in"], {"bags": 30, "kg": 1089.0})       # thick + thin together
        self.assertEqual(mill[0]["thick"]["loose_qtl"], 0.13)
        self.assertEqual(mill[1]["out"], {"bags": 5, "kg": 215.0})
        self.assertEqual(mill[1]["closing"], {"bags": 25, "kg": 874.0})

        yard = self.area("YARD")["days"][-1]
        self.assertEqual(yard["closing"], {"bags": 55, "kg": 2000.0})
        self.assertEqual(Entry.objects.filter(location="LOADING").count(), 0, "no copied rows: Loading In is calculated")

    def test_milling_out_in_qtl_reaches_loading_in_as_kg(self):
        self.stock_up()
        self.post(location="MILL", kind="OUT", bags=2, qtl="10.8")  # 10.8 qtl of the 10.89 qtl produced
        loading = self.area("LOADING")["days"][-1]
        self.assertEqual(loading["in"], {"bags": 2, "kg": 1080.0})

    def test_consumption_cannot_exceed_what_arrived(self):
        self.stock_up()
        self.post(location="YARD", kind="OUT", bags=10, kg="500")
        r = self.post(location="LOADING", kind="OUT", bags=10, kg="500.01")
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")
        self.assertIn("Husk Loading Area stock would go below zero", r.json()["message"])
        self.assertEqual(self.post(location="LOADING", kind="OUT", bags=10, kg="500").status_code, 201)

    def test_deleting_a_yard_out_that_loading_used_is_blocked(self):
        self.stock_up()
        out_id = self.post(location="YARD", kind="OUT", bags=10, kg="500").json()["data"]["id"]
        self.post(location="LOADING", kind="OUT", bags=10, kg="500")
        r = self.api.delete(f"/api/v1/entries/{out_id}")
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")
        self.assertTrue(Entry.objects.filter(pk=out_id).exists())

    def test_milling_out_checked_against_thick_plus_thin(self):
        self.stock_up()  # 1089 kg produced
        r = self.post(location="MILL", kind="OUT", bags=30, kg="1089.01")
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")
        self.assertIn("New Milling Husk stock", r.json()["message"])

    def test_backdated_out_checks_later_days(self):
        self.post(location="YARD", kind="IN", bags=5, kg="100", date=(TODAY - timedelta(days=3)).isoformat())
        self.post(location="YARD", kind="OUT", bags=5, kg="100", date=YESTERDAY.isoformat())
        r = self.post(location="YARD", kind="OUT", bags=1, kg="10", date=TWO_AGO.isoformat())
        self.assertEqual(r.json()["code"], "STOCK_NEGATIVE")

    # --- edit / delete ----------------------------------------------------
    def test_clerk_can_edit_and_delete_entries(self):
        pk = self.post(location="YARD", kind="IN", bags=1, kg="10").json()["data"]["id"]
        updated = self.api.patch(f"/api/v1/entries/{pk}", {"qtl": "0.11"}, format="json")
        self.assertEqual(updated.status_code, 200, updated.json())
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

    def test_note_edit_keeps_old_mill_weight(self):
        pk = self.post(location="MILL_THIN", kind="IN", bags=10, batch_no="B1").json()["data"]["id"]
        with self.settings(HL_MILL_BAG_QTL="0.50"):
            r = self.as_admin().patch(f"/api/v1/entries/{pk}", {"note": "checked"}, format="json")
        self.assertEqual(r.json()["data"]["kg"], 350.0)

    def test_entries_saved_before_p8_can_still_be_fixed_and_still_count(self):
        old_in = Entry.objects.create(date=YESTERDAY, location="LOADING", kind="IN", bags=1, kg="40", created_by=self.clerk)
        r = self.api.patch(f"/api/v1/entries/{old_in.pk}", {"note": "old manual In"}, format="json")
        self.assertEqual(r.status_code, 200, r.json())
        self.assertEqual(self.area("LOADING")["days"][-1]["in"], {"bags": 1, "kg": 40.0})
        r = self.api.patch(f"/api/v1/entries/{old_in.pk}", {"kind": "IN", "kg": "41"}, format="json")
        self.assertEqual(r.status_code, 400, "changing the type re-applies the P8 rules")

    # --- reports ----------------------------------------------------------
    def test_today(self):
        self.stock_up()
        self.post(location="YARD", kind="OUT", bags=145, kg="5000")
        data = self.api.get(f"/api/v1/stock/today?date={YESTERDAY}").json()["data"]
        self.assertEqual([a["area"] for a in data["areas"]], ["YARD", "MILL", "LOADING"])
        yard = data["areas"][0]
        self.assertEqual(yard["label"], "Yard Husk Stock")
        self.assertEqual(yard["opening"], {"bags": 200, "kg": 7000.0})
        self.assertEqual(yard["out"], {"bags": 145, "kg": 5000.0})
        self.assertEqual(data["total_closing"], {"bags": 55 + 30 + 145, "kg": 2000 + 1089 + 5000.0})

    def test_report_closings_separate_and_combined(self):
        self.stock_up()
        self.post(location="YARD", kind="OUT", bags=145, kg="5000")
        data = self.api.get("/api/v1/stock/report", {"areas": "yard,MILL", "from": TWO_AGO, "to": YESTERDAY}).json()["data"]
        self.assertEqual(data["areas"], ["YARD", "MILL"])
        last = data["days"][-1]
        self.assertEqual(last["YARD"], {"bags": 55, "kg": 2000.0})
        self.assertEqual(last["MILL"], {"bags": 30, "kg": 1089.0})
        self.assertEqual(last["combined"], {"bags": 85, "kg": 3089.0})
        self.assertNotIn("LOADING", last)
        one = self.api.get("/api/v1/stock/report", {"areas": "LOADING", "to": YESTERDAY}).json()["data"]
        self.assertNotIn("combined", one["days"][-1])
        every = self.api.get("/api/v1/stock/report", {"to": YESTERDAY}).json()["data"]
        self.assertEqual(every["areas"], ["YARD", "MILL", "LOADING"])

    def test_to_date_alone_means_from_the_1st_of_that_month(self):
        to = TODAY.replace(day=10) if TODAY.day >= 10 else TODAY
        data = self.area("YARD", **{"from": "", "to": to.isoformat()})
        self.assertEqual(data["from"], to.replace(day=1).isoformat())
        self.assertEqual(data["to"], to.isoformat())
        self.assertEqual(len(data["days"]), to.day)

    def test_range_params(self):
        def code(path, **params):
            return self.api.get(path, params).json().get("code")
        self.assertEqual(code("/api/v1/stock/area", area="YARD", to="10.12.26"), "INVALID_DATE")
        self.assertEqual(code("/api/v1/stock/area", area="YARD", **{"from": YESTERDAY, "to": TWO_AGO}), "INVALID_RANGE")
        self.assertEqual(code("/api/v1/stock/area", area="YARD", **{"from": TODAY - timedelta(days=400), "to": TODAY}), "RANGE_TOO_LONG")
        self.assertEqual(code("/api/v1/stock/area", area="GARAGE"), "INVALID_AREA")
        self.assertEqual(code("/api/v1/stock/report", areas="YARD,X"), "INVALID_AREA")
        self.assertEqual(code("/api/v1/entries"), "FILTER_REQUIRED")
        future = self.api.get("/api/v1/stock/area", {"area": "YARD", "to": (TODAY + timedelta(days=5)).isoformat()}).json()["data"]
        self.assertEqual(future["to"], TODAY.isoformat(), "days after today are cut off")

    def test_entries_list_by_area_and_range(self):
        self.stock_up()
        self.post(location="MILL", kind="OUT", bags=1, kg="35")
        self.post(location="YARD", kind="OUT", bags=1, kg="10")
        mill = self.api.get("/api/v1/entries", {"area": "MILL", "from": TWO_AGO, "to": YESTERDAY}).json()["data"]
        self.assertEqual(sorted(e["location"] for e in mill), ["MILL", "MILL_THICK", "MILL_THIN"])
        day = self.api.get("/api/v1/entries", {"date": YESTERDAY, "area": "YARD"}).json()["data"]
        self.assertEqual([(e["location"], e["kind"]) for e in day], [("YARD", "OUT")])

    def test_loading_entries_include_the_outs_that_fill_it(self):
        self.stock_up()
        self.post(location="YARD", kind="OUT", bags=145, kg="5000")
        self.post(location="MILL", kind="OUT", bags=5, kg="215")
        self.post(location="LOADING", kind="OUT", bags=100, kg="3000")
        legacy = Entry.objects.create(date=YESTERDAY, location="MILL_THIN", kind="OUT", bags=1, kg="10", created_by=self.clerk)
        rng = {"from": TWO_AGO, "to": YESTERDAY}
        listed = self.api.get("/api/v1/entries", {"area": "LOADING", **rng}).json()["data"]
        self.assertEqual([(e["location"], e["kind"]) for e in listed],
                         [("YARD", "OUT"), ("MILL", "OUT"), ("LOADING", "OUT"), ("MILL_THIN", "OUT")])
        self.assertEqual(listed[-1]["id"], legacy.pk)
        consumption = self.api.get("/api/v1/entries", {"area": "LOADING", "location": "LOADING", "kind": "OUT", **rng}).json()["data"]
        self.assertEqual([(e["bags"], e["kg"]) for e in consumption], [(100, 3000.0)])
        yard = self.api.get("/api/v1/entries", {"area": "YARD", **rng}).json()["data"]
        self.assertEqual([(e["location"], e["kind"]) for e in yard], [("YARD", "IN"), ("YARD", "OUT")], "other areas unchanged")

    def test_removed_endpoints_are_gone(self):
        for path in ("/api/v1/stock/master", "/api/v1/stock/ledger", "/api/v1/stock/report-time", "/api/v1/export/month"):
            self.assertEqual(self.api.get(path).status_code, 404, path)

    def test_login_required(self):
        for path in ("/api/v1/stock/today", "/api/v1/stock/area?area=YARD", "/api/v1/stock/report", "/api/v1/config"):
            self.assertEqual(APIClient().get(path).status_code, 401, path)

    @override_settings(HL_MILL_BAG_QTL="0.40")
    def test_config_gives_bag_weight(self):
        self.assertEqual(self.api.get("/api/v1/config").json()["data"], {"mill_bag_qtl": 0.4})


class ExportApiTests(TestCase):
    def setUp(self):
        self.clerk = User.objects.create_user("clerk", password="x", role=User.Role.USER)
        self.api = APIClient()
        self.api.force_authenticate(self.clerk)

    def test_range_workbook(self):
        from io import BytesIO

        from openpyxl import load_workbook

        self.api.post("/api/v1/entries", {"date": YESTERDAY.isoformat(), "location": "YARD", "kind": "IN",
                                          "bags": 370, "kg": "22892.90", "note": "=1+1"}, format="json")
        self.api.post("/api/v1/entries", {"date": YESTERDAY.isoformat(), "location": "YARD", "kind": "OUT",
                                          "bags": 145, "qtl": "50"}, format="json")
        r = self.api.get("/api/v1/export", {"from": YESTERDAY.isoformat(), "to": YESTERDAY.isoformat()})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.assertEqual(r["Content-Disposition"], f'attachment; filename="HuskLedger_{YESTERDAY}_to_{YESTERDAY}.xlsx"')
        self.assertEqual(r["Cache-Control"], "no-store")
        wb = load_workbook(BytesIO(r.content))
        self.assertEqual(wb.sheetnames, ["Yard Husk Stock", "New Milling Husk Stock", "Husk Loading Area", "Report",
                                         "Loading Consumption", "Entries"])
        self.assertEqual([c.value for c in wb["Yard Husk Stock"][6]][1:], [0, 0, 370, 22892.9, 145, 34.483, 5000, 225, 17892.9])
        self.assertEqual([c.value for c in wb["Husk Loading Area"][6]][3:5], [145, 5000])
        self.assertEqual(wb["Entries"]["J4"].value, "'=1+1")

    def test_bad_and_future_range(self):
        self.assertEqual(self.api.get("/api/v1/export", {"to": "2026-13-01"}).json()["code"], "INVALID_DATE")
        start = (TODAY + timedelta(days=3)).isoformat()
        self.assertEqual(self.api.get("/api/v1/export", {"from": start, "to": start}).json()["code"], "RANGE_NOT_STARTED")

    def test_login_required(self):
        self.assertEqual(APIClient().get("/api/v1/export").status_code, 401)
