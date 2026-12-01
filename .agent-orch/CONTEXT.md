# Project Context

_Durable knowledge for every agent session: architecture, conventions, decisions, gotchas._

## Architecture
- Three endpoints: `backend/` Django+DRF (YOLO detect/depth, EasyOCR, faces, SOS, events), `mobile/` Expo SDK 58 / RN 0.88 app (expo-router, `src/app`), and the hardware (glasses) which posts frames to `/api/device/frame/` with a device key.
- Hardware → backend → phone: the backend records each device result as an Event; the phone polls `/api/events/?since_id=` every 3 s (`mobile/src/lib/safety.js`) and speaks it. Fall detection runs on the phone IMU (`lib/motion.js`) and on the glasses; both start the SOS countdown.

- Live walking guidance: phone streams small frames (480px) back-to-back to `/api/vision/walk/` (glasses can send task=walk to `/api/device/frame/`). `core/walk.py`: yolo26n @416, ground-plane distance, body-width corridor, stop/caution/clear + step-left/right; ~0.1 s/frame. Only caution/stop changes are saved (≤1 per 10 s per user).
- Custom models (Colab `backend/training/models_colab.ipynb`, pick MODEL footpath|path|currency; datasets + class maps in `training/footpath_data.py` GROUPS) are uploaded by an admin to `POST /api/models/<name>/` → `backend/models/<name>.pt`, hot-reloaded (`core/hotmodel.py`). footpath.pt: tactile_guide/warning, curb, stairs, pothole, open_drain, speed_bump, bollard, crosswalk, railing, wall, tree, branch, obstacle (branches/railings/walls auto-labelled with YOLOE in Colab; side railings → "close on your left"). path.pt: YOLO-seg walkable/road at 320 px; non-walkable share in the body corridor → "Something on the path ahead" (catches unnamed obstacles). currency.pt: notes 10–2000 old+new designs, tried before OCR in Money mode. Without a model each falls back to the old behaviour.
- Roboflow gotcha: workspaces <30 days old may export only 20 Universe datasets/week (`foreign_export_weekly_limit_exceeded`); the notebook caches raw downloads in Drive `MyDrive/roboflow_raw` and falls over to `ROBOFLOW_API_KEY_2`.
- SOS: local Expo module `mobile/modules/emergency` (Kotlin) sends SMS in the background (SmsManager) and places the call directly (ACTION_CALL); SEND_SMS/CALL_PHONE asked at onboarding/app start, falls back to the SMS composer/dialer. Only one contact has `call_on_sos` (server clears the others). `components/SOSCamera.js` hides behind the black SOS screen and uploads 5 photos (0, 30, 60, 90, 120 s) to `POST /api/sos/<id>/photo/` (VisionResult task=sos). During an SOS (countdown or active, `sos` from `useSafety()`) everything else pauses: `setSOSLock` mutes non-forced speech, voice listening is aborted, `useWalkGuide` stops (resumes after), guide/vision/people drop their CameraView so only SOSCamera uses the camera. Family view (`care.html`) shows recent images + a feed of hourly location pings and SOS events only.
- App camera modes: Walk (live), Read, Money, Color, People. Find, Obstacles and Barcode were removed by the owner's request.
- Navigation: `core/routing.py` proxies walking routes (OSRM foot, routing.openstreetmap.de) at `/api/route/?from=&to=` and place search (Nominatim) at `/api/places/search/?q=&near=`; no API key or map SDK. `app/guide.js` does turn-by-turn from GPS (pre-announce at 40 m, reroute when >30 m off path) and runs the camera hazard loop (`lib/useWalkGuide.js`, shared with Vision, `hazardsOnly` = silent while clear) the whole way.
- Layout (owner's choice): page bar on top of the tab pages (custom, default tab bar hidden), voice command bar pinned at the bottom of every signed-in screen (`components/VoiceBar.js`, rendered once in root `_layout.js`). Home = SOS + Navigate, Walk, Read text, Where am I. SOS (countdown or active) = full black screen with red "SOS", double tap anywhere stops it.
- Voice: whole-phrase page names ("home page", "settings", "safety page", "go back") switch pages; "navigate to X" tries saved places, then map search.

- Glasses firmware in `firmware/` (README there). Sensor board registers + pairs and hands the key to the CAM over UART; CAM streams walk frames only while the phone polls `/api/device/live/` (in-memory `_live` in services.py fuses latest glasses walk result with LiDAR distance; needs the single gunicorn worker). `useWalkGuide` switches to that feed in Glasses mode when the glasses are online. The latest glasses JPEG is also kept in `_live` and served at `GET /api/device/live/frame/` (204 when not fresh); `components/GlassesFeed.js` shows it on Vision/Guide, keyed by `seq` from /device/live/. A device `fall` event starts the phone SOS countdown.
- Pairing code only exists while a device has no owner. Unpairing (app Glasses page, or admin Devices → action "Unpair") now creates the new code on the server immediately (shown in admin); reinstalling the APK makes a new account, so unpair first.
- Owner now uses an ESP32-S3 CAM board: `firmware/glasses_s3/` (I2C SDA=GPIO2 SCL=GPIO1, buttons GPIO14 SOS / GPIO21 MODE to GND). Button events (type=button, data.action sos|mode|voice) reach the phone via the event poll (1 s in Glasses mode): sos → `startCountdown` in safety.js, mode/voice → `onGlassesButton` listener in VoiceBar (mode cycles Walk→People→Money→Read via `/vision?task=…&auto=1&src=glasses`).
- Older single-board firmware `firmware/glasses_onboard/` (owner asked for one .ino): ESP32-CAM does camera + sensors itself, I2C SDA=IO14 SCL=IO15, XSHUT=IO13, camera SCCB on I2C port 1. Same endpoints as the two-board pair.
- Glasses wiring (given to owner): ESP32-CAM (AI-Thinker) streams video on its own WiFi; separate ESP32 DevKit reads VL53L0X (0x29) + MPU6050 (0x68, AD0=GND) on one I2C bus SDA=21 SCL=22, 3V3; VL53 XSHUT=19, VL53 GPIO1=18, MPU INT=23; ESP32 UART2 TX17->CAM GPIO13, RX16<-CAM GPIO14 (spare link). Shared 5V/2A supply, common GND.

## Conventions
- Speech: `say()` for content (own TTS, always heard), `sayUI()` for interface feedback (routes through TalkBack when it is on). Both in `mobile/src/lib/speech.js`.
- Owner wants the app lean: reuse shared hooks/components, no extra deps or over-chatty speech.
- Main screens use `BigAction` (ui.js): full-width, ≥88pt, one action per line. Palette in `lib/theme.js`: black/grey + single yellow accent; red/green/orange for meaning only.

## Decisions
- Live backend: https://capstone.greygoose.baby via agent-orch preview; root `package.json` start → `backend/serve.sh` (migrate, collectstatic, gunicorn 1 worker/8 threads on $PORT). Env in root `.env` (DEBUG=False, ADMIN_USERNAME + ADMIN_PASSWORD; `setup_demo` re-applies them on every start). SQLite at `backend/db.sqlite3`.
- App defaults to that server (`DEFAULT_SERVER` in theme.js). Onboarding is one button: permissions + auto-created account (`quickStart` in store.js), no typing.
- APK is built by GitHub Actions (`.github/workflows/android-apk.yml`, expo prebuild + gradle, arm64 only) and published as the rolling release `android-latest`. This server is aarch64 with little disk, so it can't build Android locally.

## Gotchas
- Depth model costs ~2.7 s/frame on this CPU, so ENABLE_DEPTH=False in .env; distances come from ground plane/object size.
- To check the app bundle here: `npx expo export --platform android --no-bytecode` (hermesc is x86-only). Delete mobile/node_modules afterwards; disk is tight.
- Backend venv (`backend/.venv`) uses CPU torch from download.pytorch.org/whl/cpu; PyPI aarch64 torch pulls CUDA and won't fit on disk (~3 GB free).
- Media (`/media/`, camera frames + face photos) is served by `django.views.static.serve` in `config/urls.py`, because `static()` does nothing with DEBUG=False.
- App is dark-only (`userInterfaceStyle: dark`); light mode not done yet.
