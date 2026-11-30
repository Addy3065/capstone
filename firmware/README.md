# Glasses firmware

**Current hardware: ESP32-S3 CAM** → `glasses_s3/` (board "ESP32S3 Dev Module", PSRAM "OPI PSRAM", USB CDC On Boot
enabled). Camera + LiDAR + MPU6050 + 2 buttons on one board; I2C SDA=GPIO2 SCL=GPIO1; SOS button GPIO14 (double click
= SOS countdown on the phone), MODE button GPIO21 (click = next mode Walk→People→Money→Read, double click = phone
voice command). Buttons go to GND (internal pull-ups). Sends `/api/device/event/` type=button, data.action=sos|mode|voice.

**Single-board option (simplest):** `glasses_onboard/` runs camera + LiDAR + MPU6050 on the ESP32-CAM alone
(board "AI Thinker ESP32-CAM", partition "Huge APP", libraries VL53L0X + ArduinoJson 7). Sensors share I2C on
IO14 (SDA) / IO15 (SCL), VL53 XSHUT on IO13, power from CAM 3V3; no DevKit. Wiring is in the sketch header.

**Two-board option:** two Arduino sketches, one per board. Set the WiFi names/passwords at the top of **both**.

| Sketch | Board (Arduino IDE) | Libraries |
|---|---|---|
| `glasses_sensors/` | ESP32 Dev Module | VL53L0X (Pololu), ArduinoJson 7 |
| `glasses_cam/` | AI Thinker ESP32-CAM, partition "Huge APP" | ArduinoJson 7 |

Flow: the sensor board registers with the backend and prints a 6-digit pairing code on the Serial Monitor
(115200); enter it on the app's Glasses page and set the app to Glasses mode. It passes the device key to
the camera board over the UART link. Walk page / navigation then use the glasses camera + LiDAR; a fall
starts the phone's SOS countdown.

Endpoints used: `/api/device/register/`, `/telemetry/` (LiDAR every 1 s, `skip_commands`), `/event/` (fall),
`/frame/` (task=walk while the phone watches, else `{"stream": false}`), `/poll/` (camera idle + commands).
