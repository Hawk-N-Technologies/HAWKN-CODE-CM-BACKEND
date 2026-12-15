# HuskLedger: Backend

Daily husk stock data entry in three sections: Yard Husk Stock, New Milling Husk Stock (thick and thin husk)
and the Husk Loading Area, plus a Report of their closing stock. It replaces the Bought Out, Milling Unit and Master Excel reports.

- Python 3.12+, Django 5.2, Django REST Framework
- PostgreSQL database `huskledger` (separate from HawkN OS and AMPL)
- Fully independent of HawkN OS, set up the same way as `AMPL_Packing_POC/`: own folder, database, process, port (**8020**) and cookies (`hl_sessionid`, `hl_csrftoken`)
- Frontend: `HuskLedger/` in the HAWKN-CODE-CM-FRONTEND repo (port 5190)
- Roles: **ADMIN** and **USER**

## Database (once, as `postgres`)

```sql
CREATE ROLE huskledger_user WITH LOGIN PASSWORD 'strong-unique-password';
CREATE DATABASE huskledger OWNER huskledger_user ENCODING 'UTF8';
\c huskledger
ALTER SCHEMA public OWNER TO huskledger_user;
ALTER ROLE huskledger_user CREATEDB;          -- development only, for tests
-- then create test_huskledger (owner huskledger_user) and run the same ALTER SCHEMA on it
```

## First-time setup

Run from inside `HuskLedger/`.

```bash
python3 -m venv .venv
source .venv/bin/activate                  # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                       # fill DJANGO_SECRET_KEY and DB_PASSWORD
python manage.py makemigrations --check --dry-run   # must say "No changes detected"
python manage.py migrate
python manage.py create_hl_user --username admin1 --role ADMIN
python manage.py create_hl_user --username clerk1 --role USER
```

## Daily use

```bash
source .venv/bin/activate
python manage.py runserver 8020
```

Check: <http://localhost:8020/api/v1/health> shows `"database": "ok"`.

## Tests

```bash
python manage.py test
```

## API

All responses use `{success, data, message}` or `{success: false, code, message, errors}`.
Weights are stored and returned in **kg**. Areas: `YARD`, `MILL`, `LOADING`.
Date filters: `to` (default today) and an optional `from` (default: the 1st of the `to` month); at most 366 days.

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/v1/health` | public |
| GET | `/api/v1/auth/csrf` | public (sets `hl_csrftoken`) |
| POST | `/api/v1/auth/login` | public, CSRF + 10/min per IP |
| POST | `/api/v1/auth/logout` · GET `/api/v1/auth/me` | signed in |
| GET | `/api/v1/entries?date=2026-12-07` or `?from=&to=` (+ `area`, `location`, `kind`) | Admin, User |
| POST | `/api/v1/entries` | Admin, User |
| GET · PATCH · DELETE | `/api/v1/entries/{id}` | Admin, User |
| GET | `/api/v1/stock/today?date=` (default today): each area's opening, in, out, closing | Admin, User |
| GET | `/api/v1/stock/area?area=YARD&from=&to=`: one row per day, like the Excel sheet | Admin, User |
| GET | `/api/v1/stock/report?areas=YARD,MILL&from=&to=`: closing per area per day, + `combined` | Admin, User |
| GET | `/api/v1/export?from=&to=` (downloads `HuskLedger_<from>_to_<to>.xlsx`) | Admin, User |
| GET | `/api/v1/config` (milling bag weight for the entry preview) | Admin, User |
| GET | `/api/v1/users` | **Admin only** |
| POST | `/api/v1/users` `{username, password, role, first_name, last_name}` | **Admin only** |
| PATCH | `/api/v1/users/{id}` `{first_name, last_name, role, is_active, password}` | **Admin only** |

### The three areas

| Area | In | Out | Closing |
| --- | --- | --- | --- |
| **Yard Husk Stock** (`YARD`) | Purchases: `YARD` `IN` | `YARD` `OUT` → goes to the Husk Loading Area | In − Out |
| **New Milling Husk Stock** (`MILL`) | Produced: `MILL_THICK` `IN` + `MILL_THIN` `IN` | One total: `MILL` `OUT` → goes to the Husk Loading Area | Thick + Thin − Out |
| **Husk Loading Area** (`LOADING`) | **Automatic**: Yard Out + New Milling Out | Consumption: `LOADING` `OUT` | In − Consumption |

Loading In is calculated from the Out entries, never copied, so records never clash: they only add up.
`/entries?area=LOADING` therefore also lists those Yard Out and New Milling Out entries, so every number in the
Loading table has its entry (`&location=LOADING&kind=OUT` = consumption only).
Example: Yard Out 145 bags / 5000 kg + New Milling Out 5 bags / 215 kg = Loading In 150 bags / 5215 kg.

### Entry rules

- **Yard (In / Out), New Milling Out, Loading Consumption:** send `bags` + the weight as `kg` **or** `qtl`.
  qtl is turned into kg on the server with exact decimal maths (10.8 qtl = 1080.00 kg), up to 4 decimals.
- **Thick / Thin husk (Produced):** send `bags` + `loose_qtl` + `batch_no`. kg = (bags × `HL_MILL_BAG_QTL` + loose) × 100.
- Not accepted: Loading `IN` (automatic), `MILL_THICK`/`MILL_THIN` `OUT` (Out is one total), `MILL` `IN`.
  Entries of those types saved before P8 still count and can get a note or date fix.
- Stock can never go below zero on any day in any area, including after a back-dated Out, an edit or a delete
  (deleting a Yard Out the Loading Area already used is refused) (`STOCK_NEGATIVE`). No future dates.
- Opening stock = a Yard `IN` and Thick/Thin Produced entry on the first day, with note "Opening stock".
- Every create, edit and delete is written to the audit log (Django admin → Audit logs).

### Users

- Roles: `ADMIN` (also gets Django admin access) and `USER`.
- Passwords: 10+ characters, not only numbers, not a common password, not like the username.
- No delete: deactivate instead, so the names on old entries and the audit log stay. Deactivating or resetting a password ends that user's sessions at once.
- An admin cannot deactivate or demote their own account, so there is always an active admin.

### Excel export

One workbook per date range: **Yard Husk Stock**, **New Milling Husk Stock** (Opening, Thick, Thin, Total, Out, Closing),
**Husk Loading Area** (the same columns as the screens), **Report** (closing of all three + combined),
**Loading Consumption** (consumption per day + total) and **Entries** (every entry, with who entered and edited it).
Text that users typed can never run as a formula in Excel.

## Layout

```
config/          settings (all from environment), urls, wsgi/asgi, .env loader
apps/common/     response envelope, error handler, health check, test runner
apps/accounts/   user model (ADMIN / USER), login, users admin API, create_hl_user command
apps/stock/      entries, audit log, stock maths for the 3 areas (calc.py), reports, Excel export (export.py)
tests/           automated tests
```

## Deployment

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) (server setup, Docker, nginx, backups, go-live checks)
and [`docs/production.env.example`](docs/production.env.example). The nginx example is in the frontend repo:
`HuskLedger/deploy/nginx.conf.example`.
