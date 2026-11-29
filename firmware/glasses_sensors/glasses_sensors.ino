// Smart glasses: SENSOR BOARD (ESP32 DevKit, "ESP32 Dev Module")
// - MPU6050 fall detection  -> POST /api/device/event/ {type: "fall"} -> the phone starts the SOS countdown
// - VL53L0X LiDAR distance  -> POST /api/device/telemetry/ every second (every 0.3 s while something is close)
// - Registers the glasses with the backend, prints the 6-digit pairing code, and hands the device key
//   to the camera board over the UART link (GPIO17 -> CAM IO13).
//
// Wiring: SDA 21, SCL 22 (both sensors), MPU INT 23, MPU AD0 -> GND, VL53 XSHUT 19, VL53 GPIO1 18,
//         UART2 TX 17 -> CAM IO13, RX 16 <- CAM IO14. Sensors on 3V3.
// Libraries (Library Manager): "VL53L0X" by Pololu, "ArduinoJson" by Benoit Blanchon (v7).

#include <WiFi.h>
#include <WiFiMulti.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <Wire.h>
#include <VL53L0X.h>
#include <ArduinoJson.h>

// ---------- EDIT THESE ----------
const char* WIFI_1_SSID = "YOUR_PHONE_HOTSPOT";   // used when walking outside
const char* WIFI_1_PASS = "hotspot-password";
const char* WIFI_2_SSID = "YOUR_HOME_WIFI";       // optional second network
const char* WIFI_2_PASS = "home-password";
const char* SERVER      = "https://capstone.greygoose.baby";
// --------------------------------

const char* FIRMWARE = "glasses-sensors-1.0";

// Pins
const int PIN_SDA = 21, PIN_SCL = 22, PIN_MPU_INT = 23;
const int PIN_XSHUT = 19, PIN_TOF_INT = 18;
const int PIN_LINK_TX = 17, PIN_LINK_RX = 16;
const int PIN_LED = 2;  // on-board blue LED: blinks while not paired
const uint8_t MPU = 0x68;

WiFiMulti wifiMulti;
WiFiClientSecure tls;
HTTPClient http;   // one client, kept open: HTTPS handshakes are slow on the ESP32
Preferences prefs;
VL53L0X tof;
HardwareSerial link(2);

String apiKey, deviceId, pairingCode;
bool paired = false;

// Settings from the app (sent back on every telemetry reply)
volatile bool fallEnabled = true;
volatile int obstacleCm = 100;
volatile float impactG = 2.5;

// Shared between the sensor task and the network loop
volatile int distanceCm = -1;        // -1 = nothing in range
volatile bool fallDetected = false;
volatile bool nearNow = false;
volatile float lastAx, lastAy, lastAz, lastGx, lastGy, lastGz;

// ---------------- MPU6050 (raw registers, no library needed) ----------------
void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU); Wire.write(reg); Wire.write(val); Wire.endTransmission();
}

bool mpuInit() {
  mpuWrite(0x6B, 0x01);  // wake up, gyro X clock
  mpuWrite(0x1A, 0x03);  // 44 Hz low-pass filter
  mpuWrite(0x1B, 0x08);  // gyro +-500 deg/s
  mpuWrite(0x1C, 0x10);  // accel +-8 g (impacts go well past 2 g)
  mpuWrite(0x38, 0x01);  // data-ready interrupt on INT (GPIO23), for future use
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

// ---------------- VL53L0X ----------------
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

// ---------------- Fall detection ----------------
// 1. Impact: acceleration spike above impactG (or a smaller spike right after free fall).
// 2. Wait 2 s, then check the head stayed tilted (> 50 deg from the upright position) and fairly still.
// Both together = fall. A jump, a nod or sitting down quickly does not pass step 2.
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
        // Learn the upright direction slowly while the head is calm.
        if (fabsf(a - 1) < 0.1 && gyro < 20) {
          gxB = gxB * 0.98 + ax / a * 0.02; gyB = gyB * 0.98 + ay / a * 0.02; gzB = gzB * 0.98 + az / a * 0.02;
        }
        if (a < 0.45) { if (++ffCount >= 6) freeFallAt = now; } else ffCount = 0;   // >= 60 ms of free fall
        bool afterFreeFall = freeFallAt && now - freeFallAt < 1000 && a > impactG * 0.75;
        if (fallEnabled && now > cooldownUntil && (a > impactG || afterFreeFall)) {
          impactAt = now; freeFallAt = 0;
          sumX = sumY = sumZ = sumGyro = sumA = sumA2 = 0; n = 0;
        }
      } else if (now - impactAt > 1000 && now - impactAt <= 3000) {
        // Average posture and movement over 1-3 s after the impact.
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

    // LiDAR: new reading about every 33 ms. No good reading for 1 s = reset it through XSHUT.
    if (tof.readReg(VL53L0X::RESULT_INTERRUPT_STATUS) & 0x07) {
      uint16_t mm = tof.readRangeContinuousMillimeters();
      if (!tof.timeoutOccurred() && mm != 65535) {
        tofOkAt = now;
        // 8190 means nothing in range; above 2 m readings are unreliable outdoors.
        int cm = (mm > 2000 || mm < 30) ? -1 : mm / 10;
        distanceCm = cm;
        if (cm > 0 && cm <= obstacleCm) nearNow = true;   // the network loop sends right away
      }
    } else if (now - tofOkAt > 1000) {
      tofOkAt = now;
      distanceCm = -1;
      Serial.println(tofInit() ? "[tof] reset ok" : "[tof] not responding - check wiring");
    }
    vTaskDelay(pdMS_TO_TICKS(10));   // ~100 Hz
  }
}

// ---------------- Backend ----------------
int api(const char* method, const String& path, const String& body, JsonDocument& reply) {
  if (WiFi.status() != WL_CONNECTED) return -1;
  if (!http.begin(tls, String(SERVER) + path)) return -1;
  http.addHeader("Content-Type", "application/json");
  if (apiKey.length()) http.addHeader("X-Device-Key", apiKey);
  int code = http.sendRequest(method, body);
  if (code > 0) deserializeJson(reply, http.getString());
  http.end();
  return code;
}

bool registerDevice() {
  JsonDocument req, res;
  req["device_id"] = deviceId;
  req["name"] = "Smart Glasses";
  req["firmware"] = FIRMWARE;
  req["capabilities"]["camera"] = true;
  req["capabilities"]["lidar"] = true;
  req["capabilities"]["imu"] = true;
  String body; serializeJson(req, body);
  int code = api("POST", "/api/device/register/", body, res);
  if (code == 401 || code == 409) {
    // Key lost or rejected: register again under a fresh ID.
    apiKey = ""; deviceId += "-" + String(esp_random() % 10000);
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
  req["skip_commands"] = true;   // commands are for the camera board
  float a[3] = {lastAx, lastAy, lastAz}, g[3] = {lastGx, lastGy, lastGz};
  JsonArray acc = req["accel"].to<JsonArray>(); JsonArray gyr = req["gyro"].to<JsonArray>();
  for (int i = 0; i < 3; i++) { acc.add(a[i]); gyr.add(g[i]); }
  String body; serializeJson(req, body);
  int code = api("POST", "/api/device/telemetry/", body, res);
  if (code == 401) { apiKey = ""; prefs.remove("key"); return; }
  if (code != 200) return;
  paired = res["paired"];
  applySettings(res);
  String pc = res["pairing_code"] | "";
  if (!paired && pc.length() == 0) registerDevice();  // unpaired in the app: get a fresh code
  else if (!paired && pc != pairingCode) pairingCode = pc;
}

bool sendFall() {
  JsonDocument res;
  int code = api("POST", "/api/device/event/",
                 "{\"type\":\"fall\",\"message\":\"Fall detected by glasses\",\"data\":{\"sensor\":\"mpu6050\"}}", res);
  Serial.printf("[fall] sent to server: %d\n", code);
  return code == 200;
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_XSHUT, OUTPUT);
  pinMode(PIN_TOF_INT, INPUT_PULLUP);
  pinMode(PIN_MPU_INT, INPUT);
  link.begin(115200, SERIAL_8N1, PIN_LINK_RX, PIN_LINK_TX);

  Wire.begin(PIN_SDA, PIN_SCL, 400000);
  Serial.println(mpuInit() ? "[mpu] ok" : "[mpu] NOT FOUND - check SDA/SCL/VCC/AD0");
  Serial.println(tofInit() ? "[tof] ok" : "[tof] NOT FOUND - check SDA/SCL/VIN/XSHUT");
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
  http.setTimeout(5000);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  wifiMulti.addAP(WIFI_1_SSID, WIFI_1_PASS);
  wifiMulti.addAP(WIFI_2_SSID, WIFI_2_PASS);
}

void loop() {
  static uint32_t lastTelemetry = 0, lastKeySent = 0, lastCode = 0, lastReg = 0;
  uint32_t now = millis();

  if (wifiMulti.run(3000) != WL_CONNECTED) {
    digitalWrite(PIN_LED, (now / 100) % 2);   // fast blink: no WiFi
    return;
  }
  if (apiKey.isEmpty()) {
    if (now - lastReg > 3000) { lastReg = now; registerDevice(); }
    return;
  }

  // A fall goes out first; retried until the server has it.
  if (fallDetected && (!paired || sendFall())) fallDetected = false;

  // Telemetry every second; every 0.3 s while something is close.
  if ((nearNow && now - lastTelemetry >= 300) || now - lastTelemetry >= 1000) {
    nearNow = false;
    lastTelemetry = now;
    sendTelemetry();
  }

  // Give the camera board the key (it saves it; resent in case it rebooted).
  if (now - lastKeySent > 5000) {
    lastKeySent = now;
    link.printf("KEY:%s\n", apiKey.c_str());
  }
  while (link.available()) {
    String line = link.readStringUntil('\n');
    if (line.length()) Serial.printf("[cam] %s\n", line.c_str());
  }

  if (!paired) {
    digitalWrite(PIN_LED, (now / 500) % 2);   // slow blink: waiting to be paired
    if (now - lastCode > 5000) {
      lastCode = now;
      Serial.printf("\n>>> PAIRING CODE: %s  (open the Glasses page in the app and enter it)\n\n", pairingCode.c_str());
    }
  } else {
    digitalWrite(PIN_LED, HIGH);              // solid: paired and online
  }
  delay(20);
}
