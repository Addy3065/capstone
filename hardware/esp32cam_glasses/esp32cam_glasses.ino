/*
  ESP32-CAM glasses: streams camera footage to the cloud.

  Takes a photo back-to-back and uploads each one to
  POST /api/device/frame/ (task=walk). The server analyses it and the
  phone app speaks any danger.

  Arduino IDE: board "AI Thinker ESP32-CAM", Partition scheme "Huge APP",
  library "ArduinoJson" (v7). Edit config.h first.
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
#define LED_FLASH 4    // bright white flash LED, kept off

static const char *BOUNDARY = "----glassesframe7d1";

WiFiMulti wifiMulti;
WiFiClientSecure tls;
Preferences prefs;
String apiKey, deviceId;
bool paired = false;
uint32_t lastCheck = 0, frames = 0, lastFpsAt = 0;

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
  bool psram = psramFound();
  c.fb_count = psram ? 2 : 1;
  c.fb_location = psram ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  c.grab_mode = psram ? CAMERA_GRAB_LATEST : CAMERA_GRAB_WHEN_EMPTY;  // always send the newest frame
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

void beginRequest(HTTPClient &http, const char *path) {
  http.begin(tls, String(SERVER_URL) + path);
  http.setReuse(true);  // keep the HTTPS connection open between frames
  http.setTimeout(10000);
  if (apiKey.length()) http.addHeader("X-Device-Key", apiKey);
}

// Registers the camera with the server (gets its key) and reports whether
// it has been paired to a user in the app yet.
bool checkIn() {
  lastCheck = millis();
  JsonDocument d;
  d["device_id"] = deviceId;
  d["name"] = DEVICE_NAME;
  d["firmware"] = FW_VERSION;
  d["capabilities"]["camera"] = true;
  String body;
  serializeJson(d, body);

  HTTPClient http;
  beginRequest(http, "/api/device/register/");
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  String resp = code > 0 ? http.getString() : "";
  http.end();

  if (code == 401 || code == 403) {  // saved key no longer valid: start over
    apiKey = "";
    prefs.remove("key");
    return false;
  }
  if (code == 409) {
    Serial.println("Already registered with a lost key. Unpair the glasses in the app, then press RST.");
    return false;
  }
  JsonDocument r;
  if (code != 200 || deserializeJson(r, resp)) {
    Serial.printf("Server check-in failed: HTTP %d\n", code);
    return false;
  }
  apiKey = r["api_key"].as<String>();
  prefs.putString("key", apiKey);
  paired = r["paired"] | false;
  if (!paired) {
    Serial.println("\n=====================================");
    Serial.printf("  PAIRING CODE: %s\n", (const char *)(r["pairing_code"] | ""));
    Serial.println("  App > Device tab > enter this code");
    Serial.println("=====================================");
  }
  return true;
}

void sendFrame() {
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) { Serial.println("Camera capture failed"); delay(200); return; }

  String head = String("--") + BOUNDARY + "\r\nContent-Disposition: form-data; name=\"task\"\r\n\r\nwalk\r\n--" +
                BOUNDARY + "\r\nContent-Disposition: form-data; name=\"image\"; filename=\"frame.jpg\"\r\n"
                "Content-Type: image/jpeg\r\n\r\n";
  String tail = String("\r\n--") + BOUNDARY + "--\r\n";
  size_t len = head.length() + fb->len + tail.length();
  uint8_t *body = (uint8_t *)(psramFound() ? ps_malloc(len) : malloc(len));
  if (!body) { esp_camera_fb_return(fb); return; }
  memcpy(body, head.c_str(), head.length());
  memcpy(body + head.length(), fb->buf, fb->len);
  memcpy(body + head.length() + fb->len, tail.c_str(), tail.length());
  esp_camera_fb_return(fb);

  HTTPClient http;
  beginRequest(http, "/api/device/frame/");
  http.addHeader("Content-Type", String("multipart/form-data; boundary=") + BOUNDARY);
  int code = http.POST(body, len);
  if (code > 0) http.getString();  // read the reply so the connection can be reused
  http.end();
  free(body);

  if (code == 200) {
    frames++;
  } else {
    Serial.printf("Upload failed: HTTP %d\n", code);
    if (code == 401 || code == 403 || code == 409) paired = false;  // re-check pairing
    tls.stop();
    delay(1000);
  }
  if (millis() - lastFpsAt > 10000) {
    Serial.printf("Sending %.1f frames/s\n", frames * 1000.0 / (millis() - lastFpsAt));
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
  Serial.println("\nESP32-CAM glasses " FW_VERSION);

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
  tls.setInsecure();  // HTTPS without pinning the server certificate
  lastFpsAt = millis();
}

void loop() {
  if (wifiMulti.run(8000) != WL_CONNECTED) {
    Serial.println("Connecting to Wi-Fi...");
    statusLed(millis() / 250 % 2);  // fast blink: no Wi-Fi
    delay(500);
    return;
  }
  if (!paired) {
    statusLed(millis() / 1000 % 2);  // slow blink: waiting to be paired
    if (!lastCheck || millis() - lastCheck > 10000) checkIn();
    delay(200);
    return;
  }
  statusLed(true);  // solid: streaming
  sendFrame();
}
