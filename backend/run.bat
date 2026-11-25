@echo off
cd /d %~dp0
if not exist .venv (
  python -m venv .venv
  .venv\Scripts\pip install -r requirements.txt
)
if not exist .env copy .env.example .env
.venv\Scripts\python manage.py migrate
.venv\Scripts\python manage.py setup_demo
echo.
echo   Find your PC IP with "ipconfig" and enter http://YOUR_IP:8000 in the app
echo   Admin: http://127.0.0.1:8000/admin  (admin / admin123)
echo.
.venv\Scripts\python manage.py runserver 0.0.0.0:8000 --noreload
