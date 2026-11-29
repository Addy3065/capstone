# Glasses firmware

Two Arduino sketches, one per board. Set the WiFi names/passwords at the top of **both**.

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
