# HuskLedger: Backend

Daily husk stock data entry (Yard, Loading Point, New Milling thick and thin husk).
It replaces the Bought Out, Milling Unit and Master Excel reports.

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
Weights are numbers in **kg**. Locations: `YARD`, `LOADING`, `MILL_THICK`, `MILL_THIN`.

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/v1/health` | public |
| GET | `/api/v1/auth/csrf` | public (sets `hl_csrftoken`) |
| POST | `/api/v1/auth/login` | public, CSRF + 10/min per IP |
| POST | `/api/v1/auth/logout` · GET `/api/v1/auth/me` | signed in |
| GET | `/api/v1/entries?date=2026-12-07` or `?month=2026-12` (+ `location`, `kind`) | Admin, User |
| POST | `/api/v1/entries` | Admin, User |
| GET | `/api/v1/entries/{id}` | Admin, User |
| PATCH / DELETE | `/api/v1/entries/{id}` | **Admin only** |
| GET | `/api/v1/stock/today?date=` (default today) | Admin, User |
| GET | `/api/v1/stock/ledger?month=2026-12&location=YARD` | Admin, User |
| GET | `/api/v1/stock/master?month=2026-12` | Admin, User |
| GET | `/api/v1/config` (milling bag weight for the entry preview) | Admin, User |
| GET | `/api/v1/export/month?month=2026-12` | Admin, User (downloads `HuskLedger_2026-12.xlsx`) |
| GET | `/api/v1/users` | **Admin only** |
| POST | `/api/v1/users` `{username, password, role, first_name, last_name}` | **Admin only** |
| PATCH | `/api/v1/users/{id}` `{first_name, last_name, role, is_active, password}` | **Admin only** |

### Entry rules

- **Yard / Loading Point:** send `bags` + `kg`.
- **Thick / Thin husk:** send `bags` + `loose_qtl` (+ `batch_no` for In). kg = (bags × `HL_MILL_BAG_QTL` + loose) × 100, calculated by the server.
- `kind`: `IN`, or `OUT` (dispatch, consumption, moved on). No future dates.
- Stock can never go below zero on any day, including after a back-dated Out, an edit or a delete (`STOCK_NEGATIVE`).
- Opening stock = an `IN` entry on the first day, with note "Opening stock".
- Every create, edit and delete is written to the audit log (Django admin → Audit logs).

### Users

- Roles: `ADMIN` (also gets Django admin access) and `USER`.
- Passwords: 10+ characters, not only numbers, not a common password, not like the username.
- No delete: deactivate instead, so the names on old entries and the audit log stay. Deactivating or resetting a password ends that user's sessions at once.
- An admin cannot deactivate or demote their own account, so there is always an active admin.

### Excel export

One workbook per month: **Master** (closing kg per location + total, same column order as the Husk Stock Master Report),
one sheet per location (daily opening / in / out / closing, bags + kg, or qtl for milling) and **Entries** (every entry, with who entered and edited it).
Text that users typed can never run as a formula in Excel.

### Reports

- `today`: opening, in, out and closing (bags + kg) per location, plus total closing kg.
- `ledger`: one row per day for one location, like the monthly Excel sheet. Future days are left out.
- `master`: closing kg per location per day + total, like the Husk Stock Master Report.

## Layout

```
config/          settings (all from environment), urls, wsgi/asgi, .env loader
apps/common/     response envelope, error handler, health check, test runner
apps/accounts/   user model (ADMIN / USER), login, users admin API, create_hl_user command
apps/stock/      entries, audit log, stock maths (calc.py), reports, Excel export (export.py)
tests/           automated tests
```

## Deployment

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) (server setup, Docker, nginx, backups, go-live checks)
and [`docs/production.env.example`](docs/production.env.example). The nginx example is in the frontend repo:
`HuskLedger/deploy/nginx.conf.example`.
