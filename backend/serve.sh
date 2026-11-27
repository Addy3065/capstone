#!/usr/bin/env bash
# Production start for capstone.greygoose.baby: gunicorn on $PORT (default 8000).
set -e
cd "$(dirname "$0")"
if [ ! -x .venv/bin/gunicorn ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q torch torchvision --index-url https://download.pytorch.org/whl/cpu
  .venv/bin/pip install -q -r requirements.txt
fi
[ -f .env ] || [ -f ../.env ] || cp .env.example .env
.venv/bin/python manage.py migrate --noinput
.venv/bin/python manage.py collectstatic --noinput -v 0
.venv/bin/python manage.py setup_demo
exec .venv/bin/gunicorn config.wsgi:application -b 127.0.0.1:"${PORT:-8000}" \
  --workers 1 --threads 8 --timeout 180 --access-logfile -
