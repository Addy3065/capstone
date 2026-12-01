// Smart glasses: ESP32-S3 CAM board (camera + VL53L0X LiDAR + MPU6050 + 2 buttons), one sketch.
// - Camera: while walking guidance is on in the app, streams 640x480 JPEGs to /api/device/frame/ (task=walk).
//   The app shows these frames as a live view (Vision -> Walk, and Navigate) and speaks the directions.
//   Also takes the Read / Money / People photos the app asks for.
// - MPU6050: fall = hard impact + head stays tilted and still -> phone SOS countdown.
// - VL53L0X: distance every 1 s (0.3 s while something is close) -> "obstacle ahead" on the phone.
// - SOS button:  double click -> phone SOS countdown (double tap the phone screen to stop it).
// - MODE button: single click -> next mode on the phone: Walk -> People -> Money -> Read text -> Walk ...
//                double click -> phone starts listening for a voice command.
// - Registers itself and prints the 6-digit pairing code on the Serial Monitor (115200).
//
// Wiring (as tested on the owner's board):
//   3V3    -> MPU6050 VCC, VL53L0X VIN       GND -> MPU6050 GND + AD0, VL53L0X GND
//   GPIO1  -> MPU6050 SDA, VL53L0X SDA       GPIO2 -> MPU6050 SCL, VL53L0X SCL
//   GPIO14 -> SOS button  -> GND             GPIO21 -> MODE button -> GND   (no resistors needed)
//   VL53 XSHUT, VL53 GPIO1, MPU INT: leave unconnected
// Arduino IDE (Tools): Board "ESP32S3 Dev Module", PSRAM "OPI PSRAM", Flash Size "16MB" (or what your board has),
//   Partition "Huge APP" (or "16M Flash (3MB APP)"), USB CDC On Boot "Enabled" (for Serial over the USB-C port).
// Libraries (Library Manager): "VL53L0X" by Pololu, "ArduinoJson" by Benoit Blanchon (v7).

#include "esp_camera.h"
#include "img_converters.h"
#include "esp_system.h"
#include <WiFi.h>
#include <WiFiMulti.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <Wire.h>
#include <VL53L0X.h>
#include <ArduinoJson.h>

// Set to 1 only when detailed debugging is needed.
#define DEBUG_LOGS 0

// ---------- EDIT THESE ----------
const char* WIFI_1_SSID = "YOUR_PHONE_HOTSPOT";   // used when walking outside
const char* WIFI_1_PASS = "hotspot-password";
const char* WIFI_2_SSID = "YOUR_HOME_WIFI";       // optional second network
const char* WIFI_2_PASS = "home-password";
const char* SERVER      = "https://capstone.greygoose.baby";
// --------------------------------

const char* FIRMWARE = "glasses-s3-full-2.1";

// Camera picture orientation. Set to 1 if the live view in the app is upside down (VFLIP)
// or mirrored left/right (HMIRROR). Left/right matters: the app says "step left / step right".
#define CAM_VFLIP 0
#define CAM_HMIRROR 0

// Sensors and buttons
const int PIN_SCL = 2, PIN_SDA = 1;
const int PIN_XSHUT = -1;             // set to a GPIO if you wire VL53 XSHUT (lets the sketch hard-reset it)
const uint8_t MPU = 0x68;

// Camera pins. Default: ESP32-S3-CAM / Freenove ESP32-S3 WROOM CAM (OV2640, same as ESP32-S3-EYE).
// For a Seeed XIAO ESP32S3 Sense, change 0 to 1 below (buttons then go on GPIO3 = SOS and GPIO4 = MODE).
#if 0
const int PIN_SOS = 3, PIN_MODE = 4;
#define XCLK_GPIO_NUM 10
#define SIOD_GPIO_NUM 40
#define SIOC_GPIO_NUM 39
#define Y9_GPIO_NUM 48
#define Y8_GPIO_NUM 11
#define Y7_GPIO_NUM 12
#define Y6_GPIO_NUM 14
#define Y5_GPIO_NUM 16
#define Y4_GPIO_NUM 18
#define Y3_GPIO_NUM 17
#define Y2_GPIO_NUM 15
#define VSYNC_GPIO_NUM 38
#define HREF_GPIO_NUM 47
#define PCLK_GPIO_NUM 13
#else
const int PIN_SOS = 14, PIN_MODE = 21;
#define XCLK_GPIO_NUM 15
#define SIOD_GPIO_NUM 4
#define SIOC_GPIO_NUM 5
#define Y9_GPIO_NUM 16
#define Y8_GPIO_NUM 17
#define Y7_GPIO_NUM 18
#define Y6_GPIO_NUM 12
#define Y5_GPIO_NUM 10
#define Y4_GPIO_NUM 8
#define Y3_GPIO_NUM 9
#define Y2_GPIO_NUM 11
#define VSYNC_GPIO_NUM 6
#define HREF_GPIO_NUM 7
#define PCLK_GPIO_NUM 13
#endif
#define PWDN_GPIO_NUM -1
#define RESET_GPIO_NUM -1

WiFiMulti wifiMulti;
WiFiClientSecure tls;
HTTPClient http;   // one client, kept open: a new HTTPS handshake per request costs ~0.5 s
Preferences prefs;
VL53L0X tof;

String apiKey, deviceId, pairingCode;
bool camOk = false;                   // WiFi and sensors keep working even if the camera fails
bool paired = false, streaming = false;
bool mpuOk = false, tofOk = false;

// Settings from the app (sent back on every telemetry reply)
volatile bool fallEnabled = true;
volatile int obstacleCm = 100;
volatile float impactG = 2.5;

// Shared between the sensor task and the network loop
volatile int distanceCm = -1;        // -1 = nothing in range
volatile bool fallDetected = false;
volatile bool nearNow = false;
volatile float lastAx, lastAy, lastAz, lastGx, lastGy, lastGz;
volatile bool sosPressed = false, modePressed = false, voicePressed = false;

// ================= CAMERA =================
bool cameraInit() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM; c.pin_d1 = Y3_GPIO_NUM;
  c.pin_d2 = Y4_GPIO_NUM; c.pin_d3 = Y5_GPIO_NUM;
  c.pin_d4 = Y6_GPIO_NUM; c.pin_d5 = Y7_GPIO_NUM;
  c.pin_d6 = Y8_GPIO_NUM; c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk = XCLK_GPIO_NUM; c.pin_pclk = PCLK_GPIO_NUM;
  c.pin_vsync = VSYNC_GPIO_NUM; c.pin_href = HREF_GPIO_NUM;
  c.pin_sccb_sda = SIOD_GPIO_NUM; c.pin_sccb_scl = SIOC_GPIO_NUM;
  c.sccb_i2c_port = 1;                 // Camera SCCB uses port 1; sensors use Wire/port 0.
  c.pin_pwdn = PWDN_GPIO_NUM; c.pin_reset = RESET_GPIO_NUM;
  c.xclk_freq_hz = 10000000;
  c.pixel_format = PIXFORMAT_RGB565;  // This sensor/board combination was tested in RGB565.
  c.frame_size = FRAMESIZE_VGA;       // Keep one resolution to avoid XGA/VGA FB-SIZE mismatch.
  c.jpeg_quality = 15;                // JPEG quality is applied during frame2jpg conversion.
  c.fb_count = 1;
  c.fb_location = CAMERA_FB_IN_PSRAM;
  c.grab_mode = CAMERA_GRAB_WHEN_EMPTY;

  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) {
    Serial.printf("[cam] esp_camera_init failed: 0x%x\n", err);
    return false;
  }
  sensor_t* s = esp_camera_sensor_get();
  if (s) {
    if (CAM_VFLIP) s->set_vflip(s, 1);
    if (CAM_HMIRROR) s->set_hmirror(s, 1);
  }
  Serial.println("[cam] Initialized RGB565 VGA; frames will be JPEG-encoded in software.");
  return true;
}

// ================= MPU6050 (raw registers, no library) =================
void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU); Wire.write(reg); Wire.write(val); Wire.endTransmission();
}

bool mpuInit() {
  mpuWrite(0x6B, 0x01);  // wake up, gyro X clock
  mpuWrite(0x1A, 0x03);  // 44 Hz low-pass filter
  mpuWrite(0x1B, 0x08);  // gyro +-500 deg/s
  mpuWrite(0x1C, 0x10);  // accel +-8 g
  Wire.beginTransmission(MPU); Wire.write(0x75); Wire.endTransmission(false);
  Wire.requestFrom(MPU, (uint8_t)1);
  uint8_t who = Wire.available() ? Wire.read() : 0;
  return who == 0x68 || who == 0x70 || who == 0x72;  // genuine and common clone chips
}

bool mpuRead(float& ax, float& ay, float& az, float& gx, float& gy, float& gz) {
  Wire.beginTransmission(MPU); Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(MPU, (uint8_t)14) != 14) return false;
  int16_t v[7];
  for (int i = 0; i < 7; i++) v[i] = (Wire.read() << 8) | Wire.read();
  ax = v[0] / 4096.0; ay = v[1] / 4096.0; az = v[2] / 4096.0;   // g
  gx = v[4] / 65.5;   gy = v[5] / 65.5;   gz = v[6] / 65.5;     // deg/s
  return true;
}

// ================= VL53L0X =================
bool tofInit() {
  if (PIN_XSHUT >= 0) {
    digitalWrite(PIN_XSHUT, LOW);  delay(10);   // hard reset through XSHUT
    digitalWrite(PIN_XSHUT, HIGH); delay(10);
  }
  tof.setTimeout(200);
  if (!tof.init()) return false;
  // Long-range mode: about 2 m instead of 1.2 m.
  tof.setSignalRateLimit(0.1);
  tof.setVcselPulsePeriod(VL53L0X::VcselPeriodPreRange, 18);
  tof.setVcselPulsePeriod(VL53L0X::VcselPeriodFinalRange, 14);
  tof.setMeasurementTimingBudget(33000);
  tof.startContinuous(0);
  return true;
}

// ================= Buttons (to GND, internal pull-up) =================
// A click counts on press. Two presses within 400 ms = double click; one press then 400 ms of nothing = single.
// (A method inside the struct, so the Arduino IDE's auto-generated prototypes don't trip over it.)
struct Button {
  int pin; bool raw, down; uint32_t changedAt, pressAt; int clicks;
  int read(uint32_t now) {   // returns 0 = nothing, 1 = single click, 2 = double click
    bool pressed = digitalRead(pin) == LOW;
    if (pressed != raw) { raw = pressed; changedAt = now; }
    if (now - changedAt >= 30 && down != raw) {   // 30 ms debounce
      down = raw;
      if (down) {
        clicks++; pressAt = now;
        if (clicks >= 2) { clicks = 0; return 2; }
      }
    }
    if (clicks == 1 && !down && now - pressAt > 400) { clicks = 0; return 1; }
    return 0;
  }
};
Button sosBtn = {PIN_SOS}, modeBtn = {PIN_MODE};

// ================= Sensor task (runs alongside the camera upload) =================
// Fall: 1. impact above impactG (or a smaller one right after free fall),
//       2. 1-3 s later the head is still tilted > 50 deg from upright and fairly still.
void sensorTask(void*) {
  float gxB = 0, gyB = 0, gzB = 1;     // "upright" gravity direction, learned while still
  uint32_t freeFallAt = 0, impactAt = 0, cooldownUntil = 0, tofOkAt = 0;
  int ffCount = 0;
  float sumX = 0, sumY = 0, sumZ = 0, sumGyro = 0, sumA = 0, sumA2 = 0; int n = 0;

  for (;;) {
    uint32_t now = millis();
    float ax, ay, az, gx, gy, gz;
    if (mpuOk && mpuRead(ax, ay, az, gx, gy, gz)) {
      lastAx = ax; lastAy = ay; lastAz = az; lastGx = gx; lastGy = gy; lastGz = gz;
      float a = sqrtf(ax * ax + ay * ay + az * az);
      float gyro = sqrtf(gx * gx + gy * gy + gz * gz);

      if (!impactAt) {
        if (fabsf(a - 1) < 0.1 && gyro < 20) {
          gxB = gxB * 0.98 + ax / a * 0.02; gyB = gyB * 0.98 + ay / a * 0.02; gzB = gzB * 0.98 + az / a * 0.02;
        }
        if (a < 0.45) { if (++ffCount >= 6) freeFallAt = now; } else ffCount = 0;   // >= 60 ms free fall
        bool afterFreeFall = freeFallAt && now - freeFallAt < 1000 && a > impactG * 0.75;
        if (fallEnabled && now > cooldownUntil && (a > impactG || afterFreeFall)) {
          impactAt = now; freeFallAt = 0;
          sumX = sumY = sumZ = sumGyro = sumA = sumA2 = 0; n = 0;
        }
      } else if (now - impactAt > 1000 && now - impactAt <= 3000) {
        sumX += ax; sumY += ay; sumZ += az; sumGyro += gyro; sumA += a; sumA2 += a * a; n++;
      } else if (now - impactAt > 3000) {
        if (n > 20) {
          float mx = sumX / n, my = sumY / n, mz = sumZ / n;
          float m = sqrtf(mx * mx + my * my + mz * mz);
          float b = sqrtf(gxB * gxB + gyB * gyB + gzB * gzB);
          float cosAng = (mx * gxB + my * gyB + mz * gzB) / (m * b + 1e-6);
          float angle = acosf(constrain(cosAng, -1.0f, 1.0f)) * 57.3;
          float meanA = sumA / n, stdA = sqrtf(fmaxf(sumA2 / n - meanA * meanA, 0));
          bool still = sumGyro / n < 40 && stdA < 0.25;
          #if DEBUG_LOGS
          Serial.printf("[fall] impact checked: tilt %.0f deg, still %d\n", angle, still);
          #endif
          if (angle > 50 && still) {
            fallDetected = true;
            cooldownUntil = now + 30000;
          }
        }
        impactAt = 0;
      }
    }

    // LiDAR: new reading about every 33 ms. Nothing for 1 s = initialise it again.
    if (tofOk && (tof.readReg(VL53L0X::RESULT_INTERRUPT_STATUS) & 0x07)) {
      uint16_t mm = tof.readRangeContinuousMillimeters();
      if (!tof.timeoutOccurred() && mm != 65535) {
        tofOkAt = now;
        int cm = (mm > 2000 || mm < 30) ? -1 : mm / 10;   // 8190 = nothing in range
        distanceCm = cm;
        if (cm > 0 && cm <= obstacleCm) nearNow = true;   // network loop sends right away
      }
    } else if (!tofOk && now - tofOkAt > 5000) {
      tofOkAt = now;
      tofOk = tofInit();
      if (tofOk) Serial.println("[tof] Reconnected successfully.");
    } else if (tofOk && now - tofOkAt > 1000) {
      tofOkAt = now;
      distanceCm = -1;
      tofOk = tofInit();
      if (!tofOk) Serial.println("[error] VL53L0X not responding; check GPIO1/GPIO2/3V3/GND.");
    }
    if (sosBtn.read(now) == 2) {
      sosPressed = true;
      #if DEBUG_LOGS
      Serial.println("[debug] SOS double click detected");
      #endif
    }
    int m = modeBtn.read(now);
    if (m == 1) {
      modePressed = true;
      #if DEBUG_LOGS
      Serial.println("[debug] MODE single click detected");
      #endif
    }
    if (m == 2) {
      voicePressed = true;
      #if DEBUG_LOGS
      Serial.println("[debug] MODE double click detected");
      #endif
    }
    vTaskDelay(pdMS_TO_TICKS(10));   // ~100 Hz
  }
}

// ================= Backend =================
int apiJson(const char* method, const String& path, const String& body, JsonDocument& reply) {
  if (WiFi.status() != WL_CONNECTED) return -1;
  http.setTimeout(5000);
  if (!http.begin(tls, String(SERVER) + path)) return -1;
  if (body.length()) http.addHeader("Content-Type", "application/json");
  if (apiKey.length()) http.addHeader("X-Device-Key", apiKey);
  int code = http.sendRequest(method, body);
  if (code > 0) {
    String response = http.getString();
    DeserializationError err = deserializeJson(reply, response);
    if (err) Serial.printf("[api] JSON parse failed for %s: %s\n", path.c_str(), err.c_str());
  }
  http.end();
  if (code == 401 && apiKey.length()) { apiKey = ""; prefs.remove("key"); }   // key rejected: register again
  return code;
}

// Multipart upload of one JPEG to /api/device/frame/.
int postFrame(camera_fb_t* fb, const char* task, JsonDocument& reply) {
  if (!fb) return -1;

  uint8_t* jpgBuf = nullptr;
  size_t jpgLen = 0;
  if (!frame2jpg(fb, 70, &jpgBuf, &jpgLen) || !jpgBuf || jpgLen == 0) {
    if (jpgBuf) free(jpgBuf);
    Serial.println("[camera] RGB565-to-JPEG conversion failed");
    return -1;
  }

  static uint32_t uploadNumber = 0;
  const uint32_t thisUpload = ++uploadNumber;
  const uint32_t startedAt = millis();
  Serial.printf("[camera] Upload #%lu started | task=%s | JPEG=%u bytes\n",
                (unsigned long)thisUpload, task, (unsigned)jpgLen);

  const char* boundary = "----glassesframe";
  String head = String("--") + boundary +
                "\r\nContent-Disposition: form-data; name=\"task\"\r\n\r\n" + task + "\r\n" +
                "--" + boundary +
                "\r\nContent-Disposition: form-data; name=\"image\"; filename=\"frame.jpg\"\r\n" +
                "Content-Type: image/jpeg\r\n\r\n";
  String tail = String("\r\n--") + boundary + "--\r\n";
  size_t bodyLen = head.length() + jpgLen + tail.length();

  uint8_t* body = (uint8_t*)ps_malloc(bodyLen);
  if (!body) {
    free(jpgBuf);
    Serial.printf("[camera] Multipart allocation failed (%u bytes)\n", (unsigned)bodyLen);
    return -1;
  }
  memcpy(body, head.c_str(), head.length());
  memcpy(body + head.length(), jpgBuf, jpgLen);
  memcpy(body + head.length() + jpgLen, tail.c_str(), tail.length());
  free(jpgBuf);

  http.setTimeout(12000);
  if (!http.begin(tls, String(SERVER) + "/api/device/frame/")) {
    free(body);
    Serial.println("[camera] HTTP begin failed");
    return -1;
  }
  http.addHeader("X-Device-Key", apiKey);
  http.addHeader("Content-Type", String("multipart/form-data; boundary=") + boundary);
  int code = http.POST(body, bodyLen);
  if (code > 0) {
    String response = http.getString();
    DeserializationError err = deserializeJson(reply, response);
    if (err) Serial.printf("[camera] Response JSON parse failed: %s\n", err.c_str());
  }
  http.end();
  free(body);

  Serial.printf("[camera] Upload #%lu finished | HTTP=%d | %lu ms | %s\n",
                (unsigned long)thisUpload, code, (unsigned long)(millis() - startedAt),
                code == 200 ? "SUCCESS" : "FAILED");
  if (code == 401) { apiKey = ""; prefs.remove("key"); }
  return code;
}

bool registerDevice() {
  JsonDocument req, res;
  req["device_id"] = deviceId;
  req["name"] = "Smart Glasses";
  req["firmware"] = FIRMWARE;
  req["capabilities"]["camera"] = camOk;
  req["capabilities"]["lidar"] = tofOk;
  req["capabilities"]["imu"] = mpuOk;
  String body; serializeJson(req, body);
  int code = apiJson("POST", "/api/device/register/", body, res);
  if (code == 401) {
    apiKey = "";
    prefs.remove("key");
    Serial.println("[api] Saved key rejected; retrying registration without it.");
    return false;
  }
  if (code != 200) { Serial.printf("[api] register failed: HTTP %d\n", code); return false; }
  apiKey = res["api_key"].as<String>();
  paired = res["paired"];
  String returnedCode = res["pairing_code"] | "";
  if (returnedCode.length()) pairingCode = returnedCode;
  if (apiKey.length()) prefs.putString("key", apiKey);
  Serial.printf("[api] registered as %s, paired: %d\n", deviceId.c_str(), paired);
  if (pairingCode.length()) Serial.printf("[pairing] Code received: %s\n", pairingCode.c_str());
  if (!apiKey.length()) {
    Serial.println("[api] Registration response did not contain api_key.");
    return false;
  }
  return true;
}

void applySettings(JsonDocument& res) {
  JsonObject st = res["settings"];
  if (st.isNull()) return;
  if (!st["fall_detection"].isNull()) fallEnabled = st["fall_detection"];
  if (!st["obstacle_alert_cm"].isNull()) obstacleCm = constrain((int)st["obstacle_alert_cm"], 30, 200);
  int sens = st["fall_sensitivity"] | 2;            // 1 low, 2 normal, 3 high
  impactG = sens <= 1 ? 3.0 : sens >= 3 ? 2.0 : 2.5;
}

// Paired state and pairing code come back on telemetry and poll replies. When the app (or the admin
// page) unpairs the glasses, the server makes a new code right away; show it on the Serial Monitor.
void applyPairing(JsonDocument& res) {
  if (!res["paired"].isNull()) {
    bool p = res["paired"].as<bool>();
    if (p != paired) Serial.println(p ? "[pairing] Paired with the app." : "[pairing] Unpaired by the app.");
    paired = p;
  }
  String pc = res["pairing_code"] | "";
  if (pc.length() && pc != pairingCode) {
    pairingCode = pc;
    Serial.printf("[pairing] New code: %s\n", pairingCode.c_str());
  }
}

void sendTelemetry() {
  static uint32_t telemetryNumber = 0;
  const uint32_t thisTelemetry = ++telemetryNumber;
  const uint32_t startedAt = millis();

  JsonDocument req, res;
  int d = distanceCm;
  if (d > 0) req["distance_cm"] = d; else req["distance_cm"] = nullptr;
  req["firmware"] = FIRMWARE;
  req["skip_commands"] = true;   // commands come with /poll/ and frame replies
  float a[3] = {lastAx, lastAy, lastAz}, g[3] = {lastGx, lastGy, lastGz};
  JsonArray acc = req["accel"].to<JsonArray>(); JsonArray gyr = req["gyro"].to<JsonArray>();
  for (int i = 0; i < 3; i++) { acc.add(a[i]); gyr.add(g[i]); }
  String body; serializeJson(req, body);

  Serial.printf("[sensor] Telemetry #%lu sending | distance=%s",
                (unsigned long)thisTelemetry, d > 0 ? String(d).c_str() : "out-of-range");
  Serial.printf(" cm | accel=[%.2f, %.2f, %.2f] g | gyro=[%.2f, %.2f, %.2f] deg/s\n",
                a[0], a[1], a[2], g[0], g[1], g[2]);

  int code = apiJson("POST", "/api/device/telemetry/", body, res);
  Serial.printf("[sensor] Telemetry #%lu result | HTTP=%d | time=%lu ms | result=%s\n",
                (unsigned long)thisTelemetry, code, (unsigned long)(millis() - startedAt),
                code == 200 ? "SUCCESS" : "FAILED");
  if (code != 200) return;

  applyPairing(res);
  applySettings(res);
}

bool sendFall() {
  JsonDocument res;
  int code = apiJson("POST", "/api/device/event/",
                     "{\"type\":\"fall\",\"message\":\"Fall detected by glasses\",\"data\":{\"sensor\":\"mpu6050\"}}", res);
  if (code != 200) Serial.printf("[error] Fall event upload failed: HTTP %d\n", code);
  return code == 200;
}

bool sendButton(const char* action, const char* message) {
  JsonDocument res;
  String body = String("{\"type\":\"button\",\"button\":\"") + action + "\",\"message\":\"" + message +
                "\",\"data\":{\"action\":\"" + action + "\"}}";
  int code = apiJson("POST", "/api/device/event/", body, res);
  if (code != 200) Serial.printf("[error] Button event upload failed (%s): HTTP %d\n", action, code);
  return code == 200;
}

void commandDone(int id, const char* status) {
  JsonDocument res;
  apiJson("POST", String("/api/device/commands/") + id + "/", String("{\"status\":\"") + status + "\"}", res);
}

// One still photo for Read / Money / People (VGA, same as the live frames).
void capture(const char* task, bool flash) {
  (void)flash;  // This board has no flash LED.
  camera_fb_t* fb = esp_camera_fb_get();
  if (fb) {
    JsonDocument res;
    int code = postFrame(fb, task, res);
    if (code != 200) Serial.printf("[error] %s photo upload failed: HTTP %d\n", task, code);
    esp_camera_fb_return(fb);
  } else {
    Serial.printf("[camera] Failed to capture still photo for task=%s\n", task);
  }
}

void runCommands(JsonDocument& res) {
  applyPairing(res);   // poll replies carry paired + pairing_code (frame replies don't; that's fine)
  if (!res["stream"].isNull()) {
    bool newStreaming = res["stream"].as<bool>();
    if (newStreaming != streaming) {
      streaming = newStreaming;
      Serial.println(streaming ? "[camera] Live upload ENABLED by backend (app live view on)."
                               : "[camera] Live upload DISABLED by backend.");
    }
  }
  JsonArray cmds = res["commands"];
  for (JsonObject c : cmds) {
    int id = c["id"];
    String cmd = c["command"] | "";
    #if DEBUG_LOGS
    Serial.printf("[debug] Received command: %s\n", cmd.c_str());
    #endif
    if (cmd == "vision") capture(c["payload"]["task"] | "detect", c["payload"]["flash"] | false);
    else if (cmd == "detect" || cmd == "ocr") capture(cmd.c_str(), false);
    else if (cmd == "reboot") { commandDone(id, "done"); delay(200); ESP.restart(); }
    else commandDone(id, "done");   // "speak" / "beep" are handled by the phone.
  }
}

// ================= Setup / loop =================
void setup() {
  Serial.begin(115200);
  delay(2000);

  Serial.println("\n========== ESP32-S3 SMART GLASSES BOOT ==========");
  Serial.printf("[boot] Firmware: %s\n", FIRMWARE);
  Serial.printf("[boot] Reset reason: %d\n", (int)esp_reset_reason());
  Serial.printf("[boot] Free heap: %u bytes\n", (unsigned)ESP.getFreeHeap());
  Serial.printf("[boot] PSRAM found: %s\n", psramFound() ? "YES" : "NO");
  Serial.printf("[boot] PSRAM total: %u bytes\n", (unsigned)ESP.getPsramSize());
  Serial.printf("[boot] PSRAM free: %u bytes\n", (unsigned)ESP.getFreePsram());
  Serial.println("[boot] Brownout detector remains enabled.");

  pinMode(PIN_SOS, INPUT_PULLUP);
  pinMode(PIN_MODE, INPUT_PULLUP);
  if (PIN_XSHUT >= 0) pinMode(PIN_XSHUT, OUTPUT);

  // Camera first (VGA, RGB565 -> JPEG in software).
  if (!psramFound()) {
    Serial.println("[cam] ERROR: PSRAM not detected. Check Tools > PSRAM = OPI PSRAM.");
    camOk = false;
  } else {
    Serial.println("[boot] Initializing camera...");
    camOk = cameraInit();
    Serial.println(camOk ? "[cam] OK" : "[cam] INIT FAILED");
  }

  Serial.println("[boot] Initializing I2C sensors...");
  Wire.begin(PIN_SDA, PIN_SCL, 100000);  // Sensors share GPIO1 SDA / GPIO2 SCL.
  Wire.setTimeOut(50);
  mpuOk = mpuInit();
  tofOk = tofInit();
  Serial.println(mpuOk ? "[mpu] OK" : "[mpu] NOT FOUND - check GPIO1/GPIO2/3V3/AD0");
  Serial.println(tofOk ? "[tof] OK" : "[tof] NOT FOUND - check GPIO1/GPIO2/3V3");
  if (!mpuOk || !tofOk) Serial.println("[sensor] Missing sensors will be retried where supported; camera/Wi-Fi remain active.");

  Serial.println("[boot] Creating sensor task...");
  BaseType_t taskResult = xTaskCreatePinnedToCore(
    sensorTask, "sensors", 8192, nullptr, 2, nullptr, 1
  );
  Serial.printf("[boot] Sensor task creation: %s (%d)\n",
                taskResult == pdPASS ? "OK" : "FAILED", (int)taskResult);

  Serial.println("[boot] Opening preferences...");
  prefs.begin("glasses", false);
  apiKey = prefs.getString("key", "");
  deviceId = prefs.getString("id", "");
  if (deviceId.isEmpty()) {
    deviceId = "glasses-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    prefs.putString("id", deviceId);
  }

  tls.setInsecure();
  http.setReuse(true);

  Serial.println("[boot] Starting Wi-Fi station...");
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);                 // retain responsive uploads; use a stable 5V supply
  WiFi.setTxPower(WIFI_POWER_11dBm);    // lower TX power than maximum
  wifiMulti.addAP(WIFI_1_SSID, WIFI_1_PASS);
  wifiMulti.addAP(WIFI_2_SSID, WIFI_2_PASS);
  Serial.printf("[wifi] Looking for configured networks: \"%s\" or \"%s\"\n",
                WIFI_1_SSID, WIFI_2_SSID);
  Serial.println("========== BOOT SETUP COMPLETE ==========");
}

void loop() {
  static uint32_t lastTelemetry = 0, lastPoll = 0, lastReg = 0, lastCode = 0, frames = 0, fpsAt = 0;
  static bool registrationComplete = false;
  uint32_t now = millis();

  if (wifiMulti.run(5000) != WL_CONNECTED) { Serial.printf("[wifi] connecting... (status %d)\n", WiFi.status()); delay(500); return; }
  static bool shown = false;
  if (!shown) { shown = true; Serial.printf("[wifi] CONNECTED to %s, IP %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str()); }
  // Register on every boot so paired state and pairing code are refreshed from the backend.
  if (!registrationComplete) {
    if (now - lastReg > 3000) {
      lastReg = now;
      Serial.println("[api] Registering device...");
      registrationComplete = registerDevice();
      if (!registrationComplete) Serial.println("[api] Registration will be retried.");
    }
    delay(50);
    return;
  }

  // While unpaired, keep showing the pairing code (it is only valid until a phone pairs).
  if (!paired && pairingCode.length() && now - lastCode >= 10000) {
    lastCode = now;
    Serial.printf("[pairing] Code: %s  (enter it on the app's Glasses page)\n", pairingCode.c_str());
  }

  if (apiKey.isEmpty()) {
    registrationComplete = false;
    streaming = false;
    delay(100);
    return;
  }

  // 1. A fall goes out first; retried until the server has it.
  if (fallDetected && (!paired || sendFall())) fallDetected = false;
  if (sosPressed && (!paired || sendButton("sos", "SOS button pressed on glasses"))) sosPressed = false;
  if (voicePressed && (!paired || sendButton("voice", "Voice command button"))) voicePressed = false;
  if (modePressed && (!paired || sendButton("mode", "Mode button"))) modePressed = false;

  // 2. LiDAR + IMU every second; every 0.3 s while something is close.
  if ((nearNow && now - lastTelemetry >= 300) || now - lastTelemetry >= 1000) {
    nearNow = false;
    lastTelemetry = now;
    sendTelemetry();
  }

  // 3. Camera: the backend turns streaming on while the app's Walk / Navigate screen is open
  //    (that screen shows these frames as the live view); otherwise poll for commands once a second.
  if (streaming && paired && camOk) {
    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) { delay(50); return; }
    JsonDocument res;
    int code = postFrame(fb, "walk", res);
    esp_camera_fb_return(fb);
    if (code == 200) {
      runCommands(res);
      frames++;
      if (millis() - fpsAt > 10000) {
        #if DEBUG_LOGS
        Serial.printf("[debug] Walk stream: %.1f frames/s\n", frames * 1000.0 / (millis() - fpsAt));
        #endif
        frames = 0; fpsAt = millis();
      }
    } else {
      Serial.printf("[walk] upload failed: %d\n", code);
      delay(500);
    }
    lastPoll = millis();
    delay(40);  // modest pacing between JPEG uploads
  } else if (now - lastPoll > 1000) {
    lastPoll = now;
    JsonDocument res;
    if (apiJson("GET", "/api/device/poll/", "", res) == 200) runCommands(res);
    fpsAt = millis(); frames = 0;
  } else {
    delay(20);
  }
}
