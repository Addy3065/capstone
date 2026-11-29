/*
  Smart glasses firmware for the AI-Thinker ESP32-CAM.

  Streams camera frames to the backend's walking guidance
  (POST /api/device/frame/ task=walk) and checks in every few seconds for
  pairing and commands. Results (stop / caution / clear) are saved as events
  that the phone app speaks.

  Arduino IDE: board "AI Thinker ESP32-CAM" (esp32 core 2.x or 3.x),
  Partition scheme "Huge APP", library "ArduinoJson" (v7).
  Edit config.h first.
*/
#include "esp_camera.h"
#include <WiFi.h>
#include <WiFiMulti.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include "config.h"

#define FW_VERSION "esp32cam-1.0"

// AI-Thinker ESP32-CAM pins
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
#define LED_STATUS 33  // small red LED on the back, active LOW
#define LED_FLASH 4    // bright white flash LED

static const char *BOUNDARY = "----glassesframe7d1";

WiFiMulti wifiMulti;
WiFiClientSecure tls;
Preferences prefs;
String apiKey, deviceId, lastLevel;
bool paired = false;
uint32_t lastTelemetry = 0, frames = 0, lastFpsAt = 0;

void statusLed(bool on) { digitalWrite(LED_STATUS, on ? LOW : HIGH); }

bool initCamera() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM; c.pin_d1 = Y3_GPIO_NUM; c.pin_d2 = Y4_GPIO_NUM; c.pin_d3 = Y5_GPIO_NUM;
  c.pin_d4 = Y6_GPIO_NUM; c.pin_d5 = Y7_GPIO_NUM; c.pin_d6 = Y8_GPIO_NUM; c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk = XCLK_GPIO_NUM; c.pin_pclk = PCLK_GPIO_NUM;
  c.pin_vsync = VSYNC_GPIO_NUM; c.pin_href = HREF_GPIO_NUM;
  c.pin_sccb_sda = SIOD_GPIO_NUM; c.pin_sccb_scl = SIOC_GPIO_NUM;
  c.pin_pwdn = PWDN_GPIO_NUM; c.pin_reset = RESET_GPIO_NUM;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = FRAME_SIZE;
  c.jpeg_quality = JPEG_QUALITY;
  if (psramFound()) {
    c.fb_count = 2;
    c.fb_location = CAMERA_FB_IN_PSRAM;
    c.grab_mode = CAMERA_GRAB_LATEST;  // always send the newest frame
  } else {
    c.fb_count = 1;
    c.fb_location = CAMERA_FB_IN_DRAM;
    c.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  }
  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) {
    Serial.printf("Camera init failed (0x%x). Check the ribbon cable and power.\n", err);
    return false;
  }
  sensor_t *s = esp_camera_sensor_get();
  s->set_vflip(s, CAM_VFLIP);
  s->set_hmirror(s, CAM_HMIRROR);
  return true;
}

void beginRequest(HTTPClient &http, const String &path) {
  http.begin(tls, String(SERVER_URL) + path);
  http.setReuse(true);  // keep the TLS connection open between frames
  http.setTimeout(10000);
  if (apiKey.length()) http.addHeader("X-Device-Key", apiKey);
}

int postJson(const String &path, JsonDocument &doc, String &resp) {
  String body;
  serializeJson(doc, body);
  HTTPClient http;
  beginRequest(http, path);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  resp = code > 0 ? http.getString() : "";
  http.end();
  return code;
}

int postFrame(camera_fb_t *fb, const char *task, String &resp) {
  String head = String("--") + BOUNDARY + "\r\nContent-Disposition: form-data; name=\"task\"\r\n\r\n" + task +
                "\r\n--" + BOUNDARY +
                "\r\nContent-Disposition: form-data; name=\"image\"; filename=\"frame.jpg\"\r\n"
                "Content-Type: image/jpeg\r\n\r\n";
  String tail = String("\r\n--") + BOUNDARY + "--\r\n";
  size_t len = head.length() + fb->len + tail.length();
  uint8_t *body = (uint8_t *)(psramFound() ? ps_malloc(len) : malloc(len));
  if (!body) return -1;
  memcpy(body, head.c_str(), head.length());
  memcpy(body + head.length(), fb->buf, fb->len);
  memcpy(body + head.length() + fb->len, tail.c_str(), tail.length());

  HTTPClient http;
  beginRequest(http, "/api/device/frame/");
  http.addHeader("Content-Type", String("multipart/form-data; boundary=") + BOUNDARY);
  int code = http.POST(body, len);
  resp = code > 0 ? http.getString() : "";
  http.end();
  free(body);
  return code;
}

void forgetKey() {
  apiKey = "";
  prefs.remove("key");
}

void showPairing(const char *code) {
  if (code && *code) {
    Serial.println();
    Serial.println("=====================================");
    Serial.printf("  PAIRING CODE: %s\n", code);
    Serial.println("  App > Device tab > enter this code");
    Serial.println("=====================================");
  }
}

bool registerDevice() {
  JsonDocument d;
  d["device_id"] = deviceId;
  d["name"] = DEVICE_NAME;
  d["firmware"] = FW_VERSION;
  d["capabilities"]["camera"] = true;
  d["capabilities"]["walk"] = true;
  d["capabilities"]["speaker"] = false;
  String resp;
  int code = postJson("/api/device/register/", d, resp);
  if (code == 401 || code == 403) {  // saved key no longer valid
    forgetKey();
    code = postJson("/api/device/register/", d, resp);
  }
  if (code == 409) {
    Serial.println("This device id is already registered but its key was lost.");
    Serial.println("Remove the glasses in the app (Device > Unpair) or Django admin, then reset.");
    return false;
  }
  if (code != 200) {
    Serial.printf("Register failed: HTTP %d %s\n", code, resp.c_str());
    return false;
  }
  JsonDocument r;
  if (deserializeJson(r, resp)) return false;
  apiKey = r["api_key"].as<String>();
  prefs.putString("key", apiKey);
  paired = r["paired"] | false;
  Serial.printf("Registered as %s (%s)\n", deviceId.c_str(), paired ? "paired" : "not paired yet");
  if (!paired) showPairing(r["pairing_code"]);
  return true;
}

void reportCommand(int id, const char *status, JsonDocument &result) {
  JsonDocument d;
  d["status"] = status;
  d["result"] = result;
  String resp;
  postJson(String("/api/device/commands/") + id + "/", d, resp);
}

void runCommand(JsonObject c) {
  int id = c["id"];
  String cmd = c["command"].as<String>();
  JsonDocument result;
  Serial.printf("Command: %s\n", cmd.c_str());

  if (cmd == "detect" || cmd == "ocr" || cmd == "vision") {
    String task = cmd == "vision" ? String(c["payload"]["task"] | "scene") : cmd;
    camera_fb_t *fb = esp_camera_fb_get();
    if (!fb) { result["error"] = "camera"; reportCommand(id, "failed", result); return; }
    String resp;
    int code = postFrame(fb, task.c_str(), resp);
    esp_camera_fb_return(fb);
    JsonDocument r;
    if (code == 200 && !deserializeJson(r, resp)) {
      result["speak"] = r["speak"];
      reportCommand(id, "done", result);
    } else {
      result["error"] = String("HTTP ") + code;
      reportCommand(id, "failed", result);
    }
  } else if (cmd == "led") {
    bool on = c["payload"]["on"] | false;
    digitalWrite(LED_FLASH, on ? HIGH : LOW);
    reportCommand(id, "done", result);
  } else if (cmd == "reboot") {
    reportCommand(id, "done", result);
    delay(300);
    ESP.restart();
  } else if (cmd == "sos_clear") {
    reportCommand(id, "done", result);
  } else {  // speak, beep: no speaker on the ESP32-CAM, the phone speaks instead
    result["error"] = "not supported on ESP32-CAM";
    reportCommand(id, "failed", result);
  }
}

void telemetry() {
  lastTelemetry = millis();
  JsonDocument d;
  d["firmware"] = FW_VERSION;
  d["temperature_c"] = temperatureRead();
  d["gps"]["fix"] = false;
  String resp;
  int code = postJson("/api/device/telemetry/", d, resp);
  if (code == 401 || code == 403) { forgetKey(); return; }
  if (code != 200) { Serial.printf("Telemetry failed: HTTP %d\n", code); return; }
  JsonDocument r;
  if (deserializeJson(r, resp)) return;
  bool nowPaired = r["paired"] | false;
  if (nowPaired && !paired) Serial.println("Paired. Starting walking guidance.");
  paired = nowPaired;
  if (!paired) showPairing(r["pairing_code"]);
  for (JsonObject c : r["commands"].as<JsonArray>()) runCommand(c);
}

void walkFrame() {
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) { Serial.println("Camera capture failed"); delay(200); return; }
  String resp;
  int code = postFrame(fb, "walk", resp);
  esp_camera_fb_return(fb);

  if (code == 401 || code == 403) { forgetKey(); return; }
  if (code != 200) {
    Serial.printf("Frame failed: HTTP %d\n", code);
    tls.stop();  // drop a broken connection, reconnect next time
    delay(1000);
    return;
  }
  frames++;
  JsonDocument r;
  if (deserializeJson(r, resp)) return;
  String level = r["level"] | "clear";
  if (level != lastLevel) {
    Serial.printf("[%s] %s\n", level.c_str(), (const char *)(r["speak"] | ""));
    lastLevel = level;
  }
  if (millis() - lastFpsAt > 10000) {
    Serial.printf("%.1f frames/s, server %d ms\n", frames * 1000.0 / (millis() - lastFpsAt), (int)(r["latency_ms"] | 0));
    frames = 0;
    lastFpsAt = millis();
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_STATUS, OUTPUT);
  pinMode(LED_FLASH, OUTPUT);
  digitalWrite(LED_FLASH, LOW);
  statusLed(false);
  Serial.println("\nSmart glasses " FW_VERSION);

  if (!initCamera()) {
    delay(3000);
    ESP.restart();
  }

  uint8_t mac[6];
  WiFi.macAddress(mac);
  char id[32];
  snprintf(id, sizeof id, "esp32cam-%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  deviceId = id;

  prefs.begin("glasses", false);
  apiKey = prefs.getString("key", "");

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);  // lower latency
  wifiMulti.addAP(WIFI_SSID_1, WIFI_PASS_1);
  if (strlen(WIFI_SSID_2)) wifiMulti.addAP(WIFI_SSID_2, WIFI_PASS_2);
  tls.setInsecure();  // HTTPS without a pinned certificate
  lastFpsAt = millis();
}

void loop() {
  if (wifiMulti.run(8000) != WL_CONNECTED) {
    Serial.println("Connecting to Wi-Fi...");
    statusLed(millis() / 250 % 2);  // fast blink: no Wi-Fi
    delay(500);
    return;
  }
  if (!apiKey.length() && !registerDevice()) {
    delay(5000);
    return;
  }
  if (!lastTelemetry || millis() - lastTelemetry > TELEMETRY_MS) telemetry();
  if (!paired) {
    statusLed(millis() / 1000 % 2);  // slow blink: waiting for pairing
    delay(200);
    return;
  }
  statusLed(true);  // solid: streaming
  walkFrame();
}
