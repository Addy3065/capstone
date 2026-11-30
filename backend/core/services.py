import logging
import time
from datetime import timedelta

import requests
from django.conf import settings
from django.core.files.base import ContentFile
from django.utils import timezone

from .models import Event, LocationPoint, SOSAlert, Telemetry, VisionResult
from .vision import engine, load_image

log = logging.getLogger("core")


def record_event(user, kind, message, severity=Event.Severity.INFO, source="phone", device=None, data=None,
                 latitude=None, longitude=None):
    if user is None:
        return None
    return Event.objects.create(
        user=user, kind=kind, message=message[:255], severity=severity, source=source, device=device,
        data=data or {}, latitude=latitude, longitude=longitude,
    )


def recent_event_exists(user, kind, seconds, device=None):
    qs = Event.objects.filter(user=user, kind=kind, created_at__gte=timezone.now() - timedelta(seconds=seconds))
    if device:
        qs = qs.filter(device=device)
    return qs.exists()


def last_location(user):
    return LocationPoint.objects.filter(user=user).first()


def public_url(request, path):
    base = settings.PUBLIC_BASE_URL.rstrip("/")
    if base:
        return f"{base}{path}"
    return request.build_absolute_uri(path) if request else path


def sos_message(alert, request=None):
    profile = getattr(alert.user, "profile", None)
    name = (profile and profile.full_name) or alert.user.username
    lines = [f"EMERGENCY SOS from {name} ({alert.get_trigger_display()})."]
    if alert.maps_url:
        lines.append(f"Location: {alert.maps_url}")
    if alert.address:
        lines.append(alert.address)
    lines.append(f"Live tracking: {public_url(request, f'/track/{alert.share_token}/')}")
    return "\n".join(lines)


def send_sms(to, body):
    cfg = settings.TWILIO
    if not (cfg["SID"] and cfg["TOKEN"] and cfg["FROM"]):
        return False
    try:
        r = requests.post(
            f"https://api.twilio.com/2010-04-01/Accounts/{cfg['SID']}/Messages.json",
            data={"To": to, "From": cfg["FROM"], "Body": body},
            auth=(cfg["SID"], cfg["TOKEN"]),
            timeout=10,
        )
        return r.status_code < 300
    except requests.RequestException as exc:
        log.warning("SMS to %s failed: %s", to, exc)
        return False


def trigger_sos(user, trigger=SOSAlert.Trigger.APP, latitude=None, longitude=None, address="", note="",
                device=None, request=None):
    active = SOSAlert.objects.filter(user=user, status=SOSAlert.Status.ACTIVE).first()
    if active:
        if latitude is not None:
            active.latitude, active.longitude = latitude, longitude
            active.save(update_fields=["latitude", "longitude", "updated_at"])
        return active, False

    if latitude is None:
        point = last_location(user)
        if device and device.gps_fix:
            latitude, longitude = device.latitude, device.longitude
        elif point:
            latitude, longitude = point.latitude, point.longitude

    alert = SOSAlert.objects.create(
        user=user, trigger=trigger, latitude=latitude, longitude=longitude, address=address, note=note, device=device
    )
    body = sos_message(alert, request)
    notified = []
    for contact in user.contacts.filter(notify_sms=True):
        notified.append({"name": contact.name, "phone": contact.phone, "server_sms": send_sms(contact.phone, body)})
    alert.notified = notified
    alert.save(update_fields=["notified"])
    record_event(
        user, Event.Kind.SOS, f"SOS triggered ({alert.get_trigger_display()})", Event.Severity.CRITICAL,
        source="device" if device else "phone", device=device, data={"alert": str(alert.id)},
        latitude=latitude, longitude=longitude,
    )
    if device:
        device.commands.create(command="speak", payload={"text": "Emergency alert sent to your contacts."})
    return alert, True


def known_faces(user):
    if user is None or not user.is_authenticated:
        return []
    return [(p.name, p.embeddings) for p in user.known_people.all() if p.embeddings]


_walk_last = {}

# Live glasses state per user, kept in memory (single gunicorn worker): the latest walk result from
# the glasses camera and the latest LiDAR distance. The phone polls it via /api/device/live/ while
# walking guidance runs; the camera only streams while someone is watching.
_live = {}
LIVE_FRESH_S = 3
LIVE_WANTED_S = 6


def _live_state(user):
    return _live.setdefault(user.pk, {"walk": None, "walk_at": 0, "seq": 0, "dist": None, "dist_at": 0, "wanted": 0,
                                      "jpeg": None})


def glasses_frame(user):
    """Latest JPEG from the glasses camera (only while fresh), for the phone to show as a live view."""
    st = _live_state(user)
    return st["jpeg"] if st["jpeg"] and time.monotonic() - st["walk_at"] < LIVE_FRESH_S else None


def glasses_wanted(user):
    return user is not None and time.monotonic() < _live_state(user)["wanted"]


def glasses_live(user):
    """Walk result from the glasses camera fused with the LiDAR distance, for the phone to speak."""
    st = _live_state(user)
    now = time.monotonic()
    st["wanted"] = now + LIVE_WANTED_S
    walk = st["walk"] if now - st["walk_at"] < LIVE_FRESH_S else None
    dist = st["dist"] if now - st["dist_at"] < LIVE_FRESH_S else None
    limit = user.profile.obstacle_alert_cm if hasattr(user, "profile") else settings.SAFETY["OBSTACLE_CM"]
    out = {"seq": st["seq"], "camera": walk is not None, "frame": walk is not None and st["jpeg"] is not None, "distance_cm": dist, "level": "clear", "key": "clear",
           "speak": "Path clear.", "hazard": False}
    if walk:
        out.update(level=walk["level"], key=walk["key"], speak=walk["summary"], hazard=walk["hazard"])
    if dist is not None and 0 < dist <= limit:
        level = "stop" if dist <= limit * 0.6 else "caution"
        if out["level"] != "stop" or level == "stop":
            ahead = [o for o in (walk or {}).get("objects", []) if o.get("in_path")]
            name = min(ahead, key=lambda o: o["distance_m"])["label"] if ahead else ""
            what = name.capitalize() if name else "Wall or obstacle"
            meters = f"{dist / 100:.1f}".rstrip("0").rstrip(".")
            speak = f"Stop. {what} {meters} meters ahead." if level == "stop" else f"{what} ahead, {meters} meters."
            # Distance is bucketed into half meters so the key changes only when it really gets closer.
            out.update(level=level, speak=speak, hazard=level == "stop",
                       key=f"lidar|{level}|{name or 'wall'}|{int(dist // 50)}")
    return out


def run_walk(user, upload, source="phone", device=None):
    """One live walking-guidance frame. Kept light: the image is not stored, and only changes
    to a caution/stop state are saved to history (at most every 10 s per user)."""
    from .walk import walker
    out = walker.guide(load_image(upload, max_side=640))
    if device is not None and user is not None:
        st = _live_state(user)
        try:  # keep the raw JPEG so the phone can show what the glasses see
            upload.seek(0)
            jpeg = upload.read()
        except (AttributeError, OSError):
            jpeg = None
        st.update(walk=out, walk_at=time.monotonic(), seq=st["seq"] + 1, jpeg=jpeg)
    if user is not None and out["level"] != "clear":
        now = time.monotonic()
        last_key, last_at = _walk_last.get(user.pk, ("", 0))
        if out["key"] != last_key and now - last_at > 10:
            _walk_last[user.pk] = (out["key"], now)
            VisionResult.objects.create(
                user=user, device=device, source=source, task="walk", detections=out["objects"],
                summary=out["summary"][:500], hazard=out["hazard"], latency_ms=out["latency_ms"],
                width=out["width"], height=out["height"],
            )
            if out["hazard"]:
                record_event(user, Event.Kind.DETECTION, out["summary"], Event.Severity.WARNING, source=source,
                             device=device, data={"task": "walk"})
    return out


def run_vision(user, upload, task, source="phone", device=None, camera=None):
    img = load_image(upload, rotate=camera.rotate if camera else 0)
    out = engine.run(task, img, known=known_faces(user))
    result = VisionResult(
        user=user, device=device, camera=camera, source=source, task=task, detections=out.get("objects", []),
        text=out.get("text", ""), summary=out["summary"][:500], hazard=out.get("hazard", False),
        latency_ms=out["latency_ms"], width=out["width"], height=out["height"],
    )
    if settings.VISION["KEEP_IMAGES"] and user is not None:
        upload.seek(0)
        result.image.save(getattr(upload, "name", "frame.jpg").split("/")[-1], ContentFile(upload.read()), save=False)
    if user is not None:
        result.save()
        kind = Event.Kind.OCR if task in ("ocr", "money") else Event.Kind.DETECTION
        severity = Event.Severity.WARNING if result.hazard else Event.Severity.INFO
        record_event(user, kind, result.summary, severity, source=source, device=device,
                     data={"vision_id": result.id, "task": task})
    return result, out


def ingest_telemetry(device, data, ip=None):
    gps = data.get("gps") or {}
    now = timezone.now()
    prev_battery = device.battery_percent

    for field in ("battery_percent", "battery_voltage", "is_charging", "distance_cm", "firmware"):
        if field in data and data[field] is not None:
            setattr(device, field, data[field])
    if "leds" in data:
        device.leds = data["leds"]
    device.gps_fix = bool(gps.get("fix"))
    if gps.get("satellites") is not None:
        device.satellites = gps["satellites"]
    if device.gps_fix and gps.get("lat") is not None:
        device.latitude, device.longitude = gps["lat"], gps["lng"]
    device.last_seen = now
    device.ip_address = ip
    device.save()

    if device.owner_id and data.get("distance_cm") is not None:
        st = _live_state(device.owner)
        st.update(dist=data["distance_cm"], dist_at=time.monotonic())

    # The glasses post every second for live LiDAR; history only needs a row every 10 s.
    if not Telemetry.objects.filter(device=device, created_at__gte=now - timedelta(seconds=10)).exists():
        Telemetry.objects.create(
            device=device, battery_percent=data.get("battery_percent"), battery_voltage=data.get("battery_voltage"),
            distance_cm=data.get("distance_cm"), accel=data.get("accel"), gyro=data.get("gyro"),
            rails=data.get("rails"), temperature_c=data.get("temperature_c"), cpu_load=data.get("cpu_load"),
        )

    user = device.owner
    if user is None:
        return

    if device.gps_fix and gps.get("lat") is not None:
        last = LocationPoint.objects.filter(user=user, source="device").first()
        if not last or (now - last.created_at).total_seconds() >= 10:
            LocationPoint.objects.create(
                user=user, device=device, source="device", latitude=gps["lat"], longitude=gps["lng"],
                accuracy=gps.get("accuracy"), speed=gps.get("speed"), heading=gps.get("heading"),
            )
        active = SOSAlert.objects.filter(user=user, status=SOSAlert.Status.ACTIVE).first()
        if active:
            active.latitude, active.longitude = gps["lat"], gps["lng"]
            active.save(update_fields=["latitude", "longitude", "updated_at"])

    low = settings.SAFETY["LOW_BATTERY_PERCENT"]
    pct = data.get("battery_percent")
    if pct is not None and pct <= low and (prev_battery is None or prev_battery > low):
        record_event(user, Event.Kind.BATTERY, f"Glasses battery low: {pct:.0f}%", Event.Severity.WARNING,
                     source="device", device=device)

    dist = data.get("distance_cm")
    limit = user.profile.obstacle_alert_cm if hasattr(user, "profile") else settings.SAFETY["OBSTACLE_CM"]
    if dist is not None and 0 < dist <= limit and not recent_event_exists(user, Event.Kind.OBSTACLE, 10, device):
        record_event(user, Event.Kind.OBSTACLE, f"Obstacle {dist / 100:.1f} meters ahead", Event.Severity.WARNING,
                     source="device", device=device, data={"distance_cm": dist})


def pending_commands(device):
    cmds = list(device.commands.filter(status="pending"))
    if cmds:
        device.commands.filter(id__in=[c.id for c in cmds]).update(status="sent", updated_at=timezone.now())
    return cmds


def device_settings(device):
    profile = getattr(device.owner, "profile", None) if device.owner else None
    if not profile:
        return {}
    return {
        "speech_rate": profile.speech_rate,
        "fall_detection": profile.fall_detection,
        "fall_sensitivity": profile.fall_sensitivity,
        "obstacle_alert_cm": profile.obstacle_alert_cm,
        "sos_countdown": profile.sos_countdown,
        "language": profile.language,
    }



def camera_vision(user, camera, task):
    from .cameras import fetch_snapshot
    frame = fetch_snapshot(camera)
    camera.last_ok, camera.last_error = timezone.now(), ""
    camera.save(update_fields=["last_ok", "last_error", "updated_at"])
    return run_vision(user, frame, task, source="camera", camera=camera)


def care_activity(user, since):
    """Family view feed: one location ping per hour plus SOS alerts, newest first."""
    feed, seen = [], set()
    for lat, lng, src, at in user.locations.filter(created_at__gte=since).values_list(
            "latitude", "longitude", "source", "created_at"):  # newest first
        hour = timezone.localtime(at).replace(minute=0, second=0, microsecond=0)
        if hour not in seen:
            seen.add(hour)
            feed.append({"kind": "location", "at": at, "lat": lat, "lng": lng, "source": src})
    for e in user.events.filter(kind=Event.Kind.SOS, created_at__gte=since - timedelta(days=6))[:10]:
        feed.append({"kind": "sos", "severity": e.severity, "message": e.message, "at": e.created_at,
                     "lat": e.latitude, "lng": e.longitude})
    return sorted(feed, key=lambda x: x["at"], reverse=True)[:40]


def care_payload(user, request=None):
    profile = user.profile
    point = user.locations.first()
    device = user.devices.order_by("-last_seen").first()
    alert = user.sos_alerts.filter(status="active").first()
    since = timezone.now() - timedelta(hours=24)
    vision = user.vision_results.exclude(image="")[:8]
    return {
        "name": profile.full_name or user.username,
        "mode": profile.mode,
        "blood_group": profile.blood_group,
        "medical_notes": profile.medical_notes,
        "phone": profile.phone,
        "location": {"lat": point.latitude, "lng": point.longitude, "accuracy": point.accuracy,
                     "source": point.source, "at": point.created_at} if point else None,
        "trail": list(user.locations.filter(created_at__gte=since)[:300].values_list("latitude", "longitude"))[::-1],
        "sos": {"trigger": alert.get_trigger_display(), "at": alert.created_at,
                "track": f"/track/{alert.share_token}/"} if alert else None,
        "device": {"name": device.name, "online": device.is_online, "battery": device.battery_percent,
                   "distance_cm": device.distance_cm, "last_seen": device.last_seen} if device else None,
        "cameras": [{"name": c.name, "last_ok": c.last_ok} for c in user.cameras.all()],
        "activity": care_activity(user, since),
        "vision": [{"task": v.get_task_display(), "summary": v.summary, "at": v.created_at,
                    "image": request.build_absolute_uri(v.image.url) if request else v.image.url} for v in vision],
    }
