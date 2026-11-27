# Project Context

_Durable knowledge for every agent session: architecture, conventions, decisions, gotchas._

## Architecture
- Three endpoints: `backend/` Django+DRF (YOLO detect/depth, EasyOCR, faces, SOS, events), `mobile/` Expo SDK 58 / RN 0.88 app (expo-router, `src/app`), and the hardware (glasses) which posts frames to `/api/device/frame/` with a device key.
- Hardware → backend → phone: the backend records each device result as an Event; the phone polls `/api/events/?since_id=` every 3 s (`mobile/src/lib/safety.js`) and speaks it. Fall detection runs on the phone IMU (`lib/motion.js`) and on the glasses; both start the SOS countdown.

## Conventions
- Speech: `say()` for content (own TTS, always heard), `sayUI()` for interface feedback (routes through TalkBack when it is on). Both in `mobile/src/lib/speech.js`.
- Main screens use `BigAction` (ui.js): full-width, ≥88pt, one action per line. Palette in `lib/theme.js`: black/grey + single yellow accent; red/green/orange for meaning only.

## Decisions
- Live backend: https://capstone.greygoose.baby via agent-orch preview; root `package.json` start → `backend/serve.sh` (migrate, collectstatic, gunicorn 1 worker/8 threads on $PORT). Env in root `.env` (DEBUG=False, ADMIN_USERNAME + ADMIN_PASSWORD; `setup_demo` re-applies them on every start). SQLite at `backend/db.sqlite3`.
- App defaults to that server (`DEFAULT_SERVER` in theme.js). Onboarding is one button: permissions + auto-created account (`quickStart` in store.js), no typing.
- APK is built by GitHub Actions (`.github/workflows/android-apk.yml`, expo prebuild + gradle, arm64 only) and published as the rolling release `android-latest`. This server is aarch64 with little disk, so it can't build Android locally.

## Gotchas
- Backend venv (`backend/.venv`) uses CPU torch from download.pytorch.org/whl/cpu; PyPI aarch64 torch pulls CUDA and won't fit on disk (~3 GB free).
- App is dark-only (`userInterfaceStyle: dark`); light mode not done yet.
