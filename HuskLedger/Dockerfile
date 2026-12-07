# HuskLedger backend. Build from repository root:
#   docker build -f HuskLedger/Dockerfile -t huskledger-backend .
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=32449 \
    DB_CONN_MAX_AGE=60

WORKDIR /HuskLedger

COPY HuskLedger/requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY HuskLedger/ .

RUN useradd --create-home --uid 10001 appuser && chown -R appuser /HuskLedger
USER appuser

EXPOSE 32449

# Configuration comes from environment variables at runtime (see .env.example).
CMD ["sh", "-c", "python manage.py migrate --noinput && python manage.py collectstatic --noinput && gunicorn config.wsgi:application --bind 0.0.0.0:${PORT} --workers ${GUNICORN_WORKERS:-3} --timeout 30 --access-logfile -"]
