// ---- Edit these before flashing ----

// Wi-Fi: the glasses try each network in turn. Put your phone hotspot first
// so they work outdoors, and home Wi-Fi second for testing.
#define WIFI_SSID_1 "YourPhoneHotspot"
#define WIFI_PASS_1 "hotspot-password"
#define WIFI_SSID_2 ""
#define WIFI_PASS_2 ""

// Backend (no trailing slash).
#define SERVER_URL "https://capstone.greygoose.baby"
#define DEVICE_NAME "Smart Glasses"

// Camera. HVGA = 480x320, the same size the phone app sends.
// Lower JPEG_QUALITY number = better image but bigger upload (10-15 is good).
#define FRAME_SIZE FRAMESIZE_HVGA
#define JPEG_QUALITY 12
// Set to 1 if the picture comes out upside down / mirrored on the glasses.
#define CAM_VFLIP 0
#define CAM_HMIRROR 0

// How often the glasses check in (pairing, commands, battery). Milliseconds.
#define TELEMETRY_MS 10000
