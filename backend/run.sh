#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if [ ! -d .venv ]; then
  python3 -m venv .venv
  .venv/bin/pip install -r requirements.txt
fi
[ -f .env ] || cp .env.example .env
.venv/bin/python manage.py migrate
.venv/bin/python manage.py setup_demo
IP=$(hostname -I 2>/dev/null | awk '{print $1}')
[ -z "$IP" ] && IP=$(ipconfig getifaddr en0 2>/dev/null)
echo ""
echo "  Server:  http://${IP:-YOUR_PC_IP}:8000   (enter this in the app)"
echo "  Admin:   http://127.0.0.1:8000/admin   (admin / admin123)"
echo ""
.venv/bin/python manage.py runserver 0.0.0.0:8000 --noreload
