# Project Context

_Durable knowledge for every agent session: architecture, conventions, decisions, gotchas._

## Architecture
- Three endpoints: `backend/` Django+DRF (YOLO detect/depth, EasyOCR, faces, SOS, events), `mobile/` Expo SDK 58 / RN 0.88 app (expo-router, `src/app`), and the hardware (glasses) which posts frames to `/api/device/frame/` with a device key.
- Hardware → backend → phone: the backend records each device result as an Event; the phone polls `/api/events/?since_id=` every 3 s (`mobile/src/lib/safety.js`) and speaks it. Fall detection runs on the phone IMU (`lib/motion.js`) and on the glasses; both start the SOS countdown.

- Live walking guidance: phone streams small frames (480px) back-to-back to `/api/vision/walk/` (glasses can send task=walk to `/api/device/frame/`). `core/walk.py`: yolo26n @416, ground-plane distance, body-width corridor, stop/caution/clear + step-left/right; ~0.1 s/frame. Only caution/stop changes are saved (≤1 per 10 s per user).
- Footpath hazards: custom YOLO `backend/models/footpath.pt` (classes tactile_guide/warning, curb, stairs, pothole, open_drain, speed_bump, bollard, crosswalk), trained in Colab with `backend/training/footpath_colab.ipynb` (datasets + class mapping in `footpath_data.py`, ROBOFLOW_API_KEY in .env), uploaded by an admin to `POST /api/models/footpath/`; hot-reloaded on file change. Adds ~100 ms/frame. Without it, braille blocks fall back to `models/tactile.pt` or the yellow colour+texture detector.
- App camera modes: Walk (live), Read, Money, Color, People. Find, Obstacles and Barcode were removed by the owner's request.

## Conventions
- Speech: `say()` for content (own TTS, always heard), `sayUI()` for interface feedback (routes through TalkBack when it is on). Both in `mobile/src/lib/speech.js`.
- Main screens use `BigAction` (ui.js): full-width, ≥88pt, one action per line. Palette in `lib/theme.js`: black/grey + single yellow accent; red/green/orange for meaning only.

## Decisions
- Live backend: https://capstone.greygoose.baby via agent-orch preview; root `package.json` start → `backend/serve.sh` (migrate, collectstatic, gunicorn 1 worker/8 threads on $PORT). Env in root `.env` (DEBUG=False, ADMIN_USERNAME + ADMIN_PASSWORD; `setup_demo` re-applies them on every start). SQLite at `backend/db.sqlite3`.
- App defaults to that server (`DEFAULT_SERVER` in theme.js). Onboarding is one button: permissions + auto-created account (`quickStart` in store.js), no typing.
- APK is built by GitHub Actions (`.github/workflows/android-apk.yml`, expo prebuild + gradle, arm64 only) and published as the rolling release `android-latest`. This server is aarch64 with little disk, so it can't build Android locally.

## Gotchas
- Depth model costs ~2.7 s/frame on this CPU, so ENABLE_DEPTH=False in .env; distances come from ground plane/object size.
- To check the app bundle here: `npx expo export --platform android --no-bytecode` (hermesc is x86-only). Delete mobile/node_modules afterwards; disk is tight.
- Backend venv (`backend/.venv`) uses CPU torch from download.pytorch.org/whl/cpu; PyPI aarch64 torch pulls CUDA and won't fit on disk (~3 GB free).
- App is dark-only (`userInterfaceStyle: dark`); light mode not done yet.
