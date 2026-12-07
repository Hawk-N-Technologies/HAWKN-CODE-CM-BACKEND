# HuskLedger: Deployment guide

Where and how to host is the HawkN DevOps team's decision. This guide describes what the app needs
on any Linux server. It is the same setup as `AMPL_Packing_POC/` (own folder, database, process, port).

## 1. What runs where

```
Factory PC / phone browser ──HTTPS──▶ nginx (443)
                                       ├── /                React app (static files from `npm run build`)
                                       ├── /api/, /admin/   ──▶ gunicorn + Django (127.0.0.1:8020)
                                       └── /static/         Django admin CSS/JS (from `collectstatic`)
Django ──▶ PostgreSQL database `huskledger` (own database and user)
```

- **One address for everything.** The React app and the API must be on the same domain, because login uses cookies.
- **HTTPS is required** in production (secure cookies).
- HawkN OS and AMPL are not touched: separate database, process, port (8020) and cookie names (`hl_sessionid`, `hl_csrftoken`).

Code: `HuskLedger/` in HAWKN-CODE-CM-BACKEND (Django) and in HAWKN-CODE-CM-FRONTEND (React).
It reaches the server the usual way: `feature branch → dev → staging → main`.

## 2. Server requirements

| Item | Version / note |
| --- | --- |
| Python | 3.12 (the `Dockerfile` uses `python:3.12-slim`) |
| Node.js | 20+ (only to build the frontend) |
| nginx | Any recent version, with a TLS certificate |
| PostgreSQL | Existing HawkN server; database `huskledger` owned by `huskledger_user` |
| Docker | Optional; the backend has a `Dockerfile` |

## 3. Database (once)

On the PostgreSQL server, as an admin:

```sql
CREATE ROLE huskledger_user WITH LOGIN PASSWORD 'strong-unique-password';
CREATE DATABASE huskledger OWNER huskledger_user ENCODING 'UTF8';
\c huskledger
ALTER SCHEMA public OWNER TO huskledger_user;
```

`CREATEDB` is only needed where automated tests run, not on the production server.

## 4. Backend

```bash
cd HuskLedger                                  # inside HAWKN-CODE-CM-BACKEND
cp docs/production.env.example .env           # then fill in every empty value
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py check --deploy               # must say: no issues (1 silenced)
python manage.py migrate
python manage.py collectstatic --noinput      # copies admin CSS/JS into staticfiles/
python manage.py create_hl_user --username admin1 --role ADMIN
gunicorn config.wsgi:application --bind 127.0.0.1:8020 --workers 3 --timeout 30
```

Run gunicorn under a process manager (systemd, supervisor or Docker) so it restarts on reboot.

**With Docker instead:**

```bash
docker build -t huskledger-backend .
docker run -d --name huskledger-backend --restart unless-stopped --env-file .env \
  -p 127.0.0.1:8020:8020 -v /srv/huskledger/staticfiles:/app/staticfiles huskledger-backend
docker exec -it huskledger-backend python manage.py create_hl_user --username admin1 --role ADMIN
```

The container applies migrations and collects static files every time it starts. It runs as user id 10001,
so allow it to write the static folder once: `sudo mkdir -p /srv/huskledger/staticfiles && sudo chown 10001 /srv/huskledger/staticfiles`.

**Check:** `curl https://<domain>/api/v1/health` returns `"database": "ok"` and `"version": "1.0.0"`.

## 5. Frontend

```bash
cd HuskLedger                                  # inside HAWKN-CODE-CM-FRONTEND
npm ci
npm run build                                  # creates dist/
sudo mkdir -p /var/www/huskledger && sudo cp -r dist/* /var/www/huskledger/
```

No environment file is needed for the build: the app always calls `/api/v1` on its own address.
Use `deploy/nginx.conf.example` (frontend repo) as the nginx site and reload nginx.

## 6. Production settings explained

| Setting | Production value | Why |
| --- | --- | --- |
| `DJANGO_DEBUG` | `false` | No error pages with code details |
| `DJANGO_ALLOWED_HOSTS` | your domain | Rejects requests for other host names |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | `https://your-domain` | Login and forms only from your site |
| `DJANGO_BEHIND_HTTPS_PROXY` | `true` | Trust nginx's "this was HTTPS" header |
| `DJANGO_COOKIE_SECURE` | `true` | Cookies only sent over HTTPS |
| `DJANGO_SECURE_SSL_REDIRECT` | `true` | Any `http://` request is sent to `https://` |
| `DJANGO_HSTS_SECONDS` | `3600`, later `31536000` | Browsers remember to use HTTPS only |
| `DB_CONN_MAX_AGE` | `60` | Reuse database connections under gunicorn (keep `0` with `runserver`) |
| `HL_CACHE_DIR` | `/tmp/huskledger-cache` | Login-limit counters shared by all gunicorn workers |
| `HL_NUM_PROXIES` | `1` (nginx only) | Proxies in front of gunicorn, so the login limit sees the real client address |
| `HL_MILL_BAG_QTL` | `0.35` | qtl per milling bag (change only if the bag weight changes) |

## 7. Backups and updates

- **Backup** (daily, keep at least 7): `pg_dump -Fc -U huskledger_user -h <db-host> huskledger > huskledger_$(date +%F).dump`
- **Restore test** (on a spare database, once before go-live): `pg_restore -d <spare-db> huskledger_YYYY-MM-DD.dump`
- **Update the app:** pull the new code, then repeat `pip install -r requirements.txt`, `migrate`, `collectstatic`,
  restart gunicorn (or rebuild/restart the container); and `npm ci && npm run build`, then copy `dist/` again.

## 8. Go-live checks

On the server, after deployment:

1. `curl https://<domain>/api/v1/health` → `"database": "ok"`.
2. `http://<domain>` redirects to `https://`; the browser shows a valid certificate.
3. Admin signs in at `https://<domain>`. **Users** → add one User account (the real clerks get their own).
4. Signed in as that User: Today shows the 4 location cards; **+ Entry** on Yard saves one test entry.
5. **Ledger** shows the entry on today's row; **Download Excel** saves `HuskLedger_YYYY-MM.xlsx` with 6 sheets.
6. As Admin: delete the test entry; `https://<domain>/admin/` opens (Django admin) and **Audit logs** lists the create and delete.
7. From one computer, 11 sign-in attempts within a minute → the 11th shows "Too many attempts" (the limit is per address, across all workers).
8. First backup taken and the restore test done.

Before the first real day: enter each location's **opening stock** as an `In` entry dated the first day, with the note
"Opening stock" (from the last Excel closing figures). Without it, the first Out is refused as "below zero".
