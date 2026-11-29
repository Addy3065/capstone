// Smart glasses: CAMERA BOARD (AI-Thinker ESP32-CAM, board "AI Thinker ESP32-CAM")
// - While someone uses walking guidance (Walk page or navigation), streams 640x480 JPEG frames
//   back-to-back to POST /api/device/frame/ (task=walk); the backend runs the same model as for the
//   phone camera and the phone speaks the result. Otherwise it idles and checks /api/device/poll/ each second.
// - Runs app commands: "vision" (Read / Money / Color / People with the glasses camera), "detect", "ocr",
//   "led", "reboot".
// - Gets its device key from the sensor board over the UART link (IO13 <- DevKit GPIO17).
//
// Wiring: 5V + GND from the supply, IO13 <- DevKit GPIO17, IO14 -> DevKit GPIO16. Nothing else.
// Library (Library Manager): "ArduinoJson" by Benoit Blanchon (v7). Partition: "Huge APP".

#include "esp_camera.h"
#include <WiFi.h>
#include <WiFiMulti.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"

// ---------- EDIT THESE (same as the sensor board) ----------
const char* WIFI_1_SSID = "YOUR_PHONE_HOTSPOT";
const char* WIFI_1_PASS = "hotspot-password";
const char* WIFI_2_SSID = "YOUR_HOME_WIFI";
const char* WIFI_2_PASS = "home-password";
const char* SERVER      = "https://capstone.greygoose.baby";
// -----------------------------------------------------------

const int PIN_LINK_RX = 13, PIN_LINK_TX = 14;   // IO13 <- DevKit GPIO17 (TX), IO14 -> DevKit GPIO16 (RX)
const int PIN_FLASH = 4;   // white flash LED
const int PIN_RED = 33;    // small red LED on the back (on = LOW)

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
HTTPClient http;   // one client, kept open: a new HTTPS handshake per frame would cost ~0.5 s
Preferences prefs;
HardwareSerial link(1);
String apiKey;
bool streaming = false;

bool cameraInit() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0; c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM; c.pin_d1 = Y3_GPIO_NUM; c.pin_d2 = Y4_GPIO_NUM; c.pin_d3 = Y5_GPIO_NUM;
  c.pin_d4 = Y6_GPIO_NUM; c.pin_d5 = Y7_GPIO_NUM; c.pin_d6 = Y8_GPIO_NUM; c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk = XCLK_GPIO_NUM; c.pin_pclk = PCLK_GPIO_NUM; c.pin_vsync = VSYNC_GPIO_NUM;
  c.pin_href = HREF_GPIO_NUM; c.pin_sccb_sda = SIOD_GPIO_NUM; c.pin_sccb_scl = SIOC_GPIO_NUM;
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
  s->set_framesize(s, FRAMESIZE_VGA);    // 640x480 for walking: enough detail, small upload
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
  return code;
}

int apiGet(const String& path, JsonDocument& reply) {
  http.setTimeout(5000);
  http.begin(tls, String(SERVER) + path);
  http.addHeader("X-Device-Key", apiKey);
  int code = http.GET();
  if (code > 0) deserializeJson(reply, http.getString());
  http.end();
  return code;
}

void commandDone(int id, const char* status) {
  http.begin(tls, String(SERVER) + "/api/device/commands/" + id + "/");
  http.addHeader("X-Device-Key", apiKey);
  http.addHeader("Content-Type", "application/json");
  http.POST(String("{\"status\":\"") + status + "\"}");
  http.end();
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
  JsonArray cmds = res["commands"];
  if (!res["stream"].isNull()) streaming = res["stream"];
  for (JsonObject c : cmds) {
    int id = c["id"];
    String cmd = c["command"] | "";
    Serial.printf("[cmd] %s\n", cmd.c_str());
    if (cmd == "vision") capture(c["payload"]["task"] | "detect", c["payload"]["flash"] | false);
    else if (cmd == "detect" || cmd == "ocr") capture(cmd.c_str(), false);
    else if (cmd == "led") digitalWrite(PIN_FLASH, (c["payload"]["on"] | false) ? HIGH : LOW);
    else if (cmd == "reboot") { commandDone(id, "done"); delay(200); ESP.restart(); }
    // "speak" and "beep" need a speaker; the phone speaks instead.
    commandDone(id, "done");
  }
}

void readLink() {
  while (link.available()) {
    String line = link.readStringUntil('\n');
    line.trim();
    if (line.startsWith("KEY:")) {
      String key = line.substring(4);
      if (key.length() > 10 && key != apiKey) {
        apiKey = key;
        prefs.putString("key", apiKey);
        Serial.println("[link] got device key from sensor board");
      }
      link.println("ACK");
    }
  }
}

void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);   // the camera + WiFi start-up spike trips it on weak supplies
  Serial.begin(115200);
  pinMode(PIN_FLASH, OUTPUT); digitalWrite(PIN_FLASH, LOW);
  pinMode(PIN_RED, OUTPUT);   digitalWrite(PIN_RED, HIGH);
  link.begin(115200, SERIAL_8N1, PIN_LINK_RX, PIN_LINK_TX);

  if (!psramFound()) Serial.println("[cam] no PSRAM found - pick board 'AI Thinker ESP32-CAM'");
  while (!cameraInit()) {
    Serial.println("[cam] camera init FAILED - check the ribbon cable; retrying");
    delay(2000);
  }
  Serial.println("[cam] ok");

  prefs.begin("glasses", false);
  apiKey = prefs.getString("key", "");

  tls.setInsecure();
  http.setReuse(true);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);          // full speed for streaming
  wifiMulti.addAP(WIFI_1_SSID, WIFI_1_PASS);
  wifiMulti.addAP(WIFI_2_SSID, WIFI_2_PASS);
}

void loop() {
  static uint32_t lastPoll = 0, frames = 0, fpsAt = 0;
  readLink();

  if (wifiMulti.run(3000) != WL_CONNECTED) { digitalWrite(PIN_RED, (millis() / 100) % 2); return; }
  if (apiKey.isEmpty()) {                       // waiting for the sensor board
    digitalWrite(PIN_RED, (millis() / 500) % 2);
    delay(50);
    return;
  }
  digitalWrite(PIN_RED, streaming ? LOW : HIGH);  // red LED on = streaming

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
      if (code == 401) { apiKey = ""; prefs.remove("key"); }
      delay(500);
    }
    lastPoll = millis();
  } else if (millis() - lastPoll > 1000) {
    lastPoll = millis();
    JsonDocument res;
    int code = apiGet("/api/device/poll/", res);
    if (code == 200) runCommands(res);
    else if (code == 401) { apiKey = ""; prefs.remove("key"); }
    fpsAt = millis(); frames = 0;
  } else {
    delay(20);
  }
}
