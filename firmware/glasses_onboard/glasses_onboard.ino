// Smart glasses: ONE BOARD (AI-Thinker ESP32-CAM, board "AI Thinker ESP32-CAM", partition "Huge APP")
// Camera, LiDAR and MPU6050 all on the ESP32-CAM. No DevKit needed.
// - Camera: while walking guidance is on in the app, streams 640x480 JPEGs to /api/device/frame/ (task=walk),
//   the backend runs the same model as for the phone camera. Also runs app commands (Read/Money/Color/People).
// - MPU6050: fall = hard impact + head stays tilted and still -> /api/device/event/ -> phone SOS countdown.
// - VL53L0X: distance to /api/device/telemetry/ every 1 s (0.3 s while something is close) -> "obstacle ahead".
// - Registers itself and prints the 6-digit pairing code on the Serial Monitor (115200).
//
// Wiring (sensors on the CAM's free pins):
//   CAM 3V3  -> MPU6050 VCC, VL53L0X VIN      CAM GND -> MPU6050 GND, MPU6050 AD0, VL53L0X GND
//   CAM IO14 -> MPU6050 SDA, VL53L0X SDA      CAM IO15 -> MPU6050 SCL, VL53L0X SCL
//   CAM IO13 -> VL53L0X XSHUT                 MPU INT and VL53 GPIO1: leave unconnected
//   5V supply (2 A) -> CAM 5V and GND
// Libraries (Library Manager): "VL53L0X" by Pololu, "ArduinoJson" by Benoit Blanchon (v7).

#include "esp_camera.h"
#include <WiFi.h>
#include <WiFiMulti.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <Wire.h>
#include <VL53L0X.h>
#include <ArduinoJson.h>
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"

// ---------- EDIT THESE ----------
const char* WIFI_1_SSID = "YOUR_PHONE_HOTSPOT";   // used when walking outside
const char* WIFI_1_PASS = "hotspot-password";
const char* WIFI_2_SSID = "YOUR_HOME_WIFI";       // optional second network
const char* WIFI_2_PASS = "home-password";
const char* SERVER      = "https://capstone.greygoose.baby";
// --------------------------------

const char* FIRMWARE = "glasses-onboard-1.0";

// Sensor pins (the only free pins on the ESP32-CAM besides the SD card ones)
const int PIN_SDA = 14, PIN_SCL = 15, PIN_XSHUT = 13;
const int PIN_FLASH = 4;   // white flash LED
const int PIN_RED = 33;    // small red LED on the back (on = LOW)
const uint8_t MPU = 0x68;

// AI-Thinker camera pins
#define PWDN_GPIO_NUM 32
#define RESET_GPIO_NUM -1
#define XCLK_GPIO_NUM 0
#define SIOD_GPIO_NUM 26
#define SIOC_GPIO_NUM 27
#define Y9_GPIO_NUM 35
#define Y8_GPIO_NUM 34
#define Y7_GPIO_NUM 39
#define Y6_GPIO_NUM 36
#define Y5_GPIO_NUM 21
#define Y4_GPIO_NUM 19
#define Y3_GPIO_NUM 18
#define Y2_GPIO_NUM 5
#define VSYNC_GPIO_NUM 25
#define HREF_GPIO_NUM 23
#define PCLK_GPIO_NUM 22

WiFiMulti wifiMulti;
WiFiClientSecure tls;
HTTPClient http;   // one client, kept open: a new HTTPS handshake per request costs ~0.5 s
Preferences prefs;
VL53L0X tof;

String apiKey, deviceId, pairingCode;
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

// ================= CAMERA =================
bool cameraInit() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0; c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM; c.pin_d1 = Y3_GPIO_NUM; c.pin_d2 = Y4_GPIO_NUM; c.pin_d3 = Y5_GPIO_NUM;
  c.pin_d4 = Y6_GPIO_NUM; c.pin_d5 = Y7_GPIO_NUM; c.pin_d6 = Y8_GPIO_NUM; c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk = XCLK_GPIO_NUM; c.pin_pclk = PCLK_GPIO_NUM; c.pin_vsync = VSYNC_GPIO_NUM;
  c.pin_href = HREF_GPIO_NUM; c.pin_sccb_sda = SIOD_GPIO_NUM; c.pin_sccb_scl = SIOC_GPIO_NUM;
  c.sccb_i2c_port = 1;                   // camera on I2C port 1, sensors (Wire) on port 0
  c.pin_pwdn = PWDN_GPIO_NUM; c.pin_reset = RESET_GPIO_NUM;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = FRAMESIZE_XGA;          // allocate for the largest size used (1024x768 for reading)
  c.jpeg_quality = 12;
  c.fb_count = 2;
  c.fb_location = CAMERA_FB_IN_PSRAM;
  c.grab_mode = CAMERA_GRAB_LATEST;      // always the newest frame, never a stale one
  if (esp_camera_init(&c) != ESP_OK) return false;
  sensor_t* s = esp_camera_sensor_get();
  s->set_framesize(s, FRAMESIZE_VGA);    // 640x480 for walking
  s->set_quality(s, 14);
  // Uncomment if the picture is upside down on your glasses:
  // s->set_vflip(s, 1); s->set_hmirror(s, 1);
  return true;
}

void setFrame(framesize_t size, int quality) {
  sensor_t* s = esp_camera_sensor_get();
  s->set_framesize(s, size);
  s->set_quality(s, quality);
  for (int i = 0; i < 2; i++) {          // drop frames taken at the old size
    camera_fb_t* fb = esp_camera_fb_get();
    if (fb) esp_camera_fb_return(fb);
  }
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
  digitalWrite(PIN_XSHUT, LOW);  delay(10);   // hard reset through XSHUT
  digitalWrite(PIN_XSHUT, HIGH); delay(10);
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
    if (mpuRead(ax, ay, az, gx, gy, gz)) {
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
          Serial.printf("[fall] impact checked: tilt %.0f deg, still %d\n", angle, still);
          if (angle > 50 && still) {
            fallDetected = true;
            cooldownUntil = now + 30000;
          }
        }
        impactAt = 0;
      }
    }

    // LiDAR: new reading about every 33 ms. Nothing for 1 s = reset it through XSHUT.
    if (tof.readReg(VL53L0X::RESULT_INTERRUPT_STATUS) & 0x07) {
      uint16_t mm = tof.readRangeContinuousMillimeters();
      if (!tof.timeoutOccurred() && mm != 65535) {
        tofOkAt = now;
        int cm = (mm > 2000 || mm < 30) ? -1 : mm / 10;   // 8190 = nothing in range
        distanceCm = cm;
        if (cm > 0 && cm <= obstacleCm) nearNow = true;   // network loop sends right away
      }
    } else if (now - tofOkAt > 1000) {
      tofOkAt = now;
      distanceCm = -1;
      Serial.println(tofInit() ? "[tof] reset ok" : "[tof] not responding - check wiring");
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
  if (code > 0) deserializeJson(reply, http.getString());
  http.end();
  if (code == 401 && apiKey.length()) { apiKey = ""; prefs.remove("key"); }   // key rejected: register again
  return code;
}

// Multipart upload of one JPEG to /api/device/frame/.
int postFrame(camera_fb_t* fb, const char* task, JsonDocument& reply) {
  const char* B = "----glassesframe";
  String head = String("--") + B + "\r\nContent-Disposition: form-data; name=\"task\"\r\n\r\n" + task + "\r\n" +
                "--" + B + "\r\nContent-Disposition: form-data; name=\"image\"; filename=\"frame.jpg\"\r\n" +
                "Content-Type: image/jpeg\r\n\r\n";
  String tail = String("\r\n--") + B + "--\r\n";
  size_t len = head.length() + fb->len + tail.length();
  uint8_t* body = (uint8_t*)ps_malloc(len);
  if (!body) return -1;
  memcpy(body, head.c_str(), head.length());
  memcpy(body + head.length(), fb->buf, fb->len);
  memcpy(body + head.length() + fb->len, tail.c_str(), tail.length());

  http.setTimeout(8000);
  http.begin(tls, String(SERVER) + "/api/device/frame/");
  http.addHeader("X-Device-Key", apiKey);
  http.addHeader("Content-Type", String("multipart/form-data; boundary=") + B);
  int code = http.POST(body, len);
  if (code > 0) deserializeJson(reply, http.getString());
  http.end();
  free(body);
  if (code == 401) { apiKey = ""; prefs.remove("key"); }
  return code;
}

bool registerDevice() {
  JsonDocument req, res;
  req["device_id"] = deviceId;
  req["name"] = "Smart Glasses";
  req["firmware"] = FIRMWARE;
  req["capabilities"]["camera"] = true;
  req["capabilities"]["lidar"] = tofOk;
  req["capabilities"]["imu"] = mpuOk;
  String body; serializeJson(req, body);
  int code = apiJson("POST", "/api/device/register/", body, res);
  if (code == 401 || code == 409) {
    // Key lost or rejected: register again under a fresh ID.
    deviceId += "-" + String(esp_random() % 10000);
    prefs.putString("id", deviceId);
    return false;
  }
  if (code != 200) { Serial.printf("[api] register failed: %d\n", code); return false; }
  apiKey = res["api_key"].as<String>();
  paired = res["paired"];
  pairingCode = res["pairing_code"].as<String>();
  prefs.putString("key", apiKey);
  Serial.printf("[api] registered as %s, paired: %d\n", deviceId.c_str(), paired);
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

void sendTelemetry() {
  JsonDocument req, res;
  int d = distanceCm;
  if (d > 0) req["distance_cm"] = d; else req["distance_cm"] = nullptr;
  req["firmware"] = FIRMWARE;
  req["skip_commands"] = true;   // commands come with /poll/ and frame replies
  float a[3] = {lastAx, lastAy, lastAz}, g[3] = {lastGx, lastGy, lastGz};
  JsonArray acc = req["accel"].to<JsonArray>(); JsonArray gyr = req["gyro"].to<JsonArray>();
  for (int i = 0; i < 3; i++) { acc.add(a[i]); gyr.add(g[i]); }
  String body; serializeJson(req, body);
  if (apiJson("POST", "/api/device/telemetry/", body, res) != 200) return;
  paired = res["paired"];
  applySettings(res);
  String pc = res["pairing_code"] | "";
  if (!paired && pc.length() == 0) registerDevice();  // unpaired in the app: get a fresh code
  else if (!paired && pc != pairingCode) pairingCode = pc;
}

bool sendFall() {
  JsonDocument res;
  int code = apiJson("POST", "/api/device/event/",
                     "{\"type\":\"fall\",\"message\":\"Fall detected by glasses\",\"data\":{\"sensor\":\"mpu6050\"}}", res);
  Serial.printf("[fall] sent to server: %d\n", code);
  return code == 200;
}

void commandDone(int id, const char* status) {
  JsonDocument res;
  apiJson("POST", String("/api/device/commands/") + id + "/", String("{\"status\":\"") + status + "\"}", res);
}

// One still photo for Read / Money / Color / People: higher resolution, flash if asked.
void capture(const char* task, bool flash) {
  setFrame(FRAMESIZE_XGA, 10);
  if (flash) { digitalWrite(PIN_FLASH, HIGH); delay(150); }
  camera_fb_t* fb = esp_camera_fb_get();
  digitalWrite(PIN_FLASH, LOW);
  if (fb) {
    JsonDocument res;
    int code = postFrame(fb, task, res);
    Serial.printf("[cmd] %s photo sent: %d %s\n", task, code, (const char*)(res["speak"] | ""));
    esp_camera_fb_return(fb);
  }
  setFrame(FRAMESIZE_VGA, 14);
}

void runCommands(JsonDocument& res) {
  if (!res["stream"].isNull()) streaming = res["stream"];
  JsonArray cmds = res["commands"];
  for (JsonObject c : cmds) {
    int id = c["id"];
    String cmd = c["command"] | "";
    Serial.printf("[cmd] %s\n", cmd.c_str());
    if (cmd == "vision") capture(c["payload"]["task"] | "detect", c["payload"]["flash"] | false);
    else if (cmd == "detect" || cmd == "ocr") capture(cmd.c_str(), false);
    else if (cmd == "led") digitalWrite(PIN_FLASH, (c["payload"]["on"] | false) ? HIGH : LOW);
    else if (cmd == "reboot") { commandDone(id, "done"); delay(200); ESP.restart(); }
    commandDone(id, "done");   // "speak" / "beep" need a speaker; the phone speaks instead
  }
}

// ================= Setup / loop =================
void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);   // camera + WiFi start-up spike trips it on weak supplies
  Serial.begin(115200);
  pinMode(PIN_FLASH, OUTPUT); digitalWrite(PIN_FLASH, LOW);
  pinMode(PIN_RED, OUTPUT);   digitalWrite(PIN_RED, HIGH);
  pinMode(PIN_XSHUT, OUTPUT);

  if (!psramFound()) Serial.println("[cam] no PSRAM found - pick board 'AI Thinker ESP32-CAM'");
  while (!cameraInit()) {
    Serial.println("[cam] camera init FAILED - check the ribbon cable; retrying");
    delay(2000);
  }
  Serial.println("[cam] ok");

  Wire.begin(PIN_SDA, PIN_SCL, 400000);
  mpuOk = mpuInit();
  tofOk = tofInit();
  Serial.println(mpuOk ? "[mpu] ok" : "[mpu] NOT FOUND - check IO14/IO15/3V3/AD0");
  Serial.println(tofOk ? "[tof] ok" : "[tof] NOT FOUND - check IO14/IO15/3V3/XSHUT(IO13)");
  xTaskCreatePinnedToCore(sensorTask, "sensors", 4096, nullptr, 3, nullptr, 1);

  prefs.begin("glasses", false);
  apiKey = prefs.getString("key", "");
  deviceId = prefs.getString("id", "");
  if (deviceId.isEmpty()) {
    deviceId = "glasses-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    prefs.putString("id", deviceId);
  }

  tls.setInsecure();   // HTTPS without certificate pinning (fine for this project)
  http.setReuse(true);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);          // full speed for streaming
  wifiMulti.addAP(WIFI_1_SSID, WIFI_1_PASS);
  wifiMulti.addAP(WIFI_2_SSID, WIFI_2_PASS);
}

void loop() {
  static uint32_t lastTelemetry = 0, lastPoll = 0, lastReg = 0, lastCode = 0, frames = 0, fpsAt = 0;
  uint32_t now = millis();

  if (wifiMulti.run(3000) != WL_CONNECTED) { digitalWrite(PIN_RED, (now / 100) % 2); return; }  // fast blink
  if (apiKey.isEmpty()) {
    if (now - lastReg > 3000) { lastReg = now; registerDevice(); }
    delay(50);
    return;
  }

  // 1. A fall goes out first; retried until the server has it.
  if (fallDetected && (!paired || sendFall())) fallDetected = false;

  // 2. LiDAR + IMU every second; every 0.3 s while something is close.
  if ((nearNow && now - lastTelemetry >= 300) || now - lastTelemetry >= 1000) {
    nearNow = false;
    lastTelemetry = now;
    sendTelemetry();
  }

  if (!paired) {
    digitalWrite(PIN_RED, (now / 500) % 2);   // slow blink: waiting to be paired
    if (now - lastCode > 5000) {
      lastCode = now;
      Serial.printf("\n>>> PAIRING CODE: %s  (open the Glasses page in the app and enter it)\n\n", pairingCode.c_str());
    }
    delay(50);
    return;
  }
  digitalWrite(PIN_RED, streaming ? LOW : HIGH);  // red LED on = streaming

  // 3. Camera: stream walk frames while the phone is watching, otherwise check for commands each second.
  if (streaming) {
    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) { delay(50); return; }
    JsonDocument res;
    int code = postFrame(fb, "walk", res);
    esp_camera_fb_return(fb);
    if (code == 200) {
      runCommands(res);
      frames++;
      if (millis() - fpsAt > 10000) {
        Serial.printf("[walk] %.1f frames/s, last: %s\n", frames * 1000.0 / (millis() - fpsAt),
                      (const char*)(res["speak"] | ""));
        frames = 0; fpsAt = millis();
      }
    } else {
      Serial.printf("[walk] upload failed: %d\n", code);
      delay(500);
    }
    lastPoll = millis();
  } else if (now - lastPoll > 1000) {
    lastPoll = now;
    JsonDocument res;
    if (apiJson("GET", "/api/device/poll/", "", res) == 200) runCommands(res);
    fpsAt = millis(); frames = 0;
  } else {
    delay(20);
  }
}
