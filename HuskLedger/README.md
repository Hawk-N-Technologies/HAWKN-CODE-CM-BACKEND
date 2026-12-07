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

## API (phase 1)

All responses use `{success, data, message}` or `{success: false, code, message, errors}`.

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/v1/health` | public |
| GET | `/api/v1/auth/csrf` | public (sets `hl_csrftoken`) |
| POST | `/api/v1/auth/login` | public, CSRF + 10/min per IP |
| POST | `/api/v1/auth/logout` | signed in |
| GET | `/api/v1/auth/me` | signed in |

## Layout

```
config/          settings (all from environment), urls, wsgi/asgi, .env loader
apps/common/     response envelope, error handler, health check, test runner
apps/accounts/   user model (ADMIN / USER), login, create_hl_user command
tests/           automated tests
```
