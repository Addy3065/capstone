import secrets
import uuid
from datetime import timedelta

from django.conf import settings
from django.db import models
from django.utils import timezone


def new_key():
    return secrets.token_hex(24)


def new_share_token():
    return secrets.token_urlsafe(16)


class TimeStamped(models.Model):
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class Source(models.TextChoices):
    PHONE = "phone", "Phone sensors"
    DEVICE = "device", "Wearable device"
    CAMERA = "camera", "Wi-Fi camera"


class Profile(TimeStamped):
    class Mode(models.TextChoices):
        PHONE = "phone", "Phone only"
        DEVICE = "device", "Wearable hardware"

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="profile")
    full_name = models.CharField(max_length=120, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    blood_group = models.CharField(max_length=5, blank=True)
    medical_notes = models.TextField(blank=True)
    home_address = models.CharField(max_length=255, blank=True)
    mode = models.CharField(max_length=10, choices=Mode.choices, default=Mode.PHONE)
    language = models.CharField(max_length=10, default="en")
    speech_rate = models.FloatField(default=1.0)
    fall_detection = models.BooleanField(default=True)
    fall_sensitivity = models.PositiveSmallIntegerField(default=2)
    obstacle_alert_cm = models.PositiveIntegerField(default=100)
    sos_countdown = models.PositiveSmallIntegerField(default=10)
    care_token = models.CharField(max_length=32, unique=True, default=new_share_token)

    def __str__(self):
        return self.full_name or self.user.username


class EmergencyContact(TimeStamped):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="contacts")
    name = models.CharField(max_length=100)
    phone = models.CharField(max_length=20)
    relation = models.CharField(max_length=50, blank=True)
    priority = models.PositiveSmallIntegerField(default=1)
    notify_sms = models.BooleanField(default=True)
    call_on_sos = models.BooleanField(default=False)

    class Meta:
        ordering = ["priority", "name"]

    def __str__(self):
        return f"{self.name} ({self.phone})"


class Device(TimeStamped):
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="devices"
    )
    device_id = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=80, default="Smart Glasses")
    api_key = models.CharField(max_length=64, unique=True, default=new_key)
    pairing_code = models.CharField(max_length=6, blank=True)
    firmware = models.CharField(max_length=40, blank=True)
    last_seen = models.DateTimeField(null=True, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)

    battery_percent = models.FloatField(null=True, blank=True)
    battery_voltage = models.FloatField(null=True, blank=True)
    is_charging = models.BooleanField(default=False)
    distance_cm = models.FloatField(null=True, blank=True)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    gps_fix = models.BooleanField(default=False)
    satellites = models.PositiveSmallIntegerField(null=True, blank=True)
    capabilities = models.JSONField(default=dict, blank=True)
    leds = models.JSONField(default=dict, blank=True)

    def __str__(self):
        return f"{self.name} [{self.device_id}]"

    @property
    def is_online(self):
        limit = settings.SAFETY["DEVICE_OFFLINE_SECONDS"]
        return bool(self.last_seen and timezone.now() - self.last_seen < timedelta(seconds=limit))

    def regenerate_pairing_code(self):
        self.pairing_code = f"{secrets.randbelow(10**6):06d}"
        self.save(update_fields=["pairing_code", "updated_at"])
        return self.pairing_code


class WifiCamera(TimeStamped):
    class Kind(models.TextChoices):
        ESP32 = "esp32", "ESP32-CAM glasses"
        IPWEBCAM = "ipwebcam", "IP Webcam phone app"
        DROIDCAM = "droidcam", "DroidCam"
        OTHER = "other", "Other snapshot URL"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="cameras")
    name = models.CharField(max_length=80, default="Camera glasses")
    kind = models.CharField(max_length=10, choices=Kind.choices, default=Kind.ESP32)
    url = models.URLField(max_length=300)
    token = models.CharField(max_length=64, unique=True, default=new_key)
    rotate = models.PositiveSmallIntegerField(default=0)
    is_default = models.BooleanField(default=False)
    last_ok = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["-is_default", "name"]

    def __str__(self):
        return f"{self.name} ({self.url})"


class KnownPerson(TimeStamped):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="known_people")
    name = models.CharField(max_length=80)
    relation = models.CharField(max_length=50, blank=True)
    embeddings = models.JSONField(default=list)
    photo = models.ImageField(upload_to="people/", null=True, blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class Telemetry(models.Model):
    device = models.ForeignKey(Device, on_delete=models.CASCADE, related_name="telemetry")
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    battery_percent = models.FloatField(null=True, blank=True)
    battery_voltage = models.FloatField(null=True, blank=True)
    distance_cm = models.FloatField(null=True, blank=True)
    accel = models.JSONField(null=True, blank=True)
    gyro = models.JSONField(null=True, blank=True)
    rails = models.JSONField(null=True, blank=True)
    temperature_c = models.FloatField(null=True, blank=True)
    cpu_load = models.FloatField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name_plural = "telemetry"


class LocationPoint(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="locations")
    device = models.ForeignKey(Device, on_delete=models.SET_NULL, null=True, blank=True)
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.PHONE)
    latitude = models.FloatField()
    longitude = models.FloatField()
    accuracy = models.FloatField(null=True, blank=True)
    speed = models.FloatField(null=True, blank=True)
    heading = models.FloatField(null=True, blank=True)
    address = models.CharField(max_length=255, blank=True)
    created_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        ordering = ["-created_at"]

    @property
    def maps_url(self):
        return f"https://maps.google.com/?q={self.latitude:.6f},{self.longitude:.6f}"


class Event(TimeStamped):
    class Kind(models.TextChoices):
        FALL = "fall", "Fall detected"
        SOS = "sos", "SOS"
        OBSTACLE = "obstacle", "Obstacle"
        DETECTION = "detection", "Object detection"
        OCR = "ocr", "Text read"
        BUTTON = "button", "Button press"
        BATTERY = "battery", "Battery"
        DEVICE = "device", "Device status"
        LOCATION = "location", "Location"

    class Severity(models.TextChoices):
        INFO = "info", "Info"
        WARNING = "warning", "Warning"
        CRITICAL = "critical", "Critical"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="events")
    device = models.ForeignKey(Device, on_delete=models.SET_NULL, null=True, blank=True, related_name="events")
    kind = models.CharField(max_length=12, choices=Kind.choices, db_index=True)
    severity = models.CharField(max_length=10, choices=Severity.choices, default=Severity.INFO)
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.PHONE)
    message = models.CharField(max_length=255)
    data = models.JSONField(default=dict, blank=True)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    acknowledged = models.BooleanField(default=False)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["user", "-created_at"])]

    def __str__(self):
        return f"{self.get_kind_display()}: {self.message}"


class VisionResult(TimeStamped):
    class Task(models.TextChoices):
        DETECT = "detect", "Object detection"
        WALK = "walk", "Walking guidance"
        OCR = "ocr", "Text recognition"
        SCENE = "scene", "Detect + read"
        MONEY = "money", "Currency note"
        COLOR = "color", "Color & light"
        PEOPLE = "people", "People & faces"
        SOS = "sos", "SOS photo"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="vision_results")
    device = models.ForeignKey(Device, on_delete=models.SET_NULL, null=True, blank=True)
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.PHONE)
    camera = models.ForeignKey("WifiCamera", on_delete=models.SET_NULL, null=True, blank=True)
    sos = models.ForeignKey("SOSAlert", on_delete=models.SET_NULL, null=True, blank=True, related_name="photos")
    task = models.CharField(max_length=10, choices=Task.choices)
    image = models.ImageField(upload_to="vision/%Y/%m/%d/", null=True, blank=True)
    detections = models.JSONField(default=list, blank=True)
    text = models.TextField(blank=True)
    summary = models.CharField(max_length=500, blank=True)
    hazard = models.BooleanField(default=False)
    latency_ms = models.PositiveIntegerField(default=0)
    width = models.PositiveIntegerField(default=0)
    height = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["-created_at"]


class SOSAlert(TimeStamped):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        CANCELLED = "cancelled", "Cancelled"
        RESOLVED = "resolved", "Resolved"

    class Trigger(models.TextChoices):
        APP = "app", "App button"
        FALL = "fall", "Fall detection"
        SHAKE = "shake", "Phone shake"
        DEVICE_BUTTON = "device_button", "Device SOS button"
        DEVICE_FALL = "device_fall", "Device fall detection"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="sos_alerts")
    device = models.ForeignKey(Device, on_delete=models.SET_NULL, null=True, blank=True)
    trigger = models.CharField(max_length=20, choices=Trigger.choices, default=Trigger.APP)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.ACTIVE, db_index=True)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    address = models.CharField(max_length=255, blank=True)
    note = models.CharField(max_length=255, blank=True)
    share_token = models.CharField(max_length=32, unique=True, default=new_share_token)
    notified = models.JSONField(default=list, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "SOS alert"

    @property
    def maps_url(self):
        if self.latitude is None:
            return ""
        return f"https://maps.google.com/?q={self.latitude:.6f},{self.longitude:.6f}"


class SavedPlace(TimeStamped):
    class Kind(models.TextChoices):
        HOME = "home", "Home"
        WORK = "work", "Work"
        TRANSIT = "transit", "Bus / train stop"
        SHOP = "shop", "Shop"
        HEALTH = "health", "Hospital / clinic"
        OTHER = "other", "Other"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="places")
    name = models.CharField(max_length=80)
    kind = models.CharField(max_length=10, choices=Kind.choices, default=Kind.OTHER)
    latitude = models.FloatField()
    longitude = models.FloatField()
    address = models.CharField(max_length=255, blank=True)
    note = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class DeviceCommand(TimeStamped):
    class Command(models.TextChoices):
        DETECT = "detect", "Capture & detect objects"
        OCR = "ocr", "Capture & read text"
        VISION = "vision", "Capture & run a vision task"
        SPEAK = "speak", "Speak text"
        BEEP = "beep", "Beep / locate device"
        LED = "led", "Set LED"
        SOS_CLEAR = "sos_clear", "Clear SOS"
        REBOOT = "reboot", "Reboot"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        SENT = "sent", "Sent"
        DONE = "done", "Done"
        FAILED = "failed", "Failed"

    device = models.ForeignKey(Device, on_delete=models.CASCADE, related_name="commands")
    command = models.CharField(max_length=12, choices=Command.choices)
    payload = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING, db_index=True)
    result = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["created_at"]
