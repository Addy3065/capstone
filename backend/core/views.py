from datetime import timedelta

from django.contrib.auth import authenticate
from django.core.files.base import ContentFile
from django.http import HttpResponse
from django.shortcuts import get_object_or_404, render
from django.utils import timezone
from rest_framework import generics, mixins, viewsets
from rest_framework.authtoken.models import Token
from rest_framework.decorators import action, api_view, authentication_classes, permission_classes
import base64
import binascii
import io

from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAdminUser
from rest_framework.response import Response
from rest_framework.views import APIView

from . import serializers as s
from .auth import DeviceKeyAuthentication, IsDevice
from .cameras import CameraError, fetch_snapshot
from .models import Device, DeviceCommand, Event, KnownPerson, Profile, SOSAlert, VisionResult, WifiCamera
from .services import (
    camera_vision, care_payload, device_settings, glasses_frame, glasses_live, glasses_wanted, ingest_telemetry, pending_commands,
    record_event, run_vision, run_walk, sos_message, trigger_sos,
)
from .routing import RoutingError, search_places, walking_route
from .vision import VisionUnavailable, engine


def client_ip(request):
    fwd = request.META.get("HTTP_X_FORWARDED_FOR")
    return fwd.split(",")[0].strip() if fwd else request.META.get("REMOTE_ADDR")


class Limited:
    limit = 100

    def limited(self, qs):
        if self.action != "list":
            return qs
        return qs[: min(int(self.request.query_params.get("limit", self.limit)), 500)]


def float_or_none(value):
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


@api_view(["GET"])
@permission_classes([AllowAny])
def health(request):
    user = request.user if request.user.is_authenticated else None
    return Response({
        "status": "ok",
        "time": timezone.now(),
        "vision": engine.status,
        "user": user.username if user else None,
    })


class PlaceViewSet(viewsets.ModelViewSet):
    serializer_class = s.PlaceSerializer

    def get_queryset(self):
        return self.request.user.places.all()

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)


def _point(value):
    try:
        lat, lng = (float(x) for x in str(value).split(","))
    except (TypeError, ValueError):
        return None
    return (lat, lng) if -90 <= lat <= 90 and -180 <= lng <= 180 else None


@api_view(["GET"])
def route(request):
    a, b = _point(request.query_params.get("from")), _point(request.query_params.get("to"))
    if not a or not b:
        return Response({"detail": "from and to must be 'lat,lng'."}, status=400)
    try:
        return Response(walking_route(a, b))
    except RoutingError as exc:
        return Response({"detail": str(exc)}, status=502)


@api_view(["GET"])
def place_search(request):
    q = (request.query_params.get("q") or "").strip()
    if len(q) < 2:
        return Response({"detail": "Say or type a place name."}, status=400)
    try:
        return Response(search_places(q[:120], _point(request.query_params.get("near"))))
    except RoutingError as exc:
        return Response({"detail": str(exc)}, status=502)


class RegisterView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        ser = s.RegisterSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        user = ser.save()
        token, _ = Token.objects.get_or_create(user=user)
        return Response({"token": token.key, "user": s.UserSerializer(user).data}, status=201)


class LoginView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        user = authenticate(username=request.data.get("username"), password=request.data.get("password"))
        if not user:
            return Response({"detail": "Invalid username or password."}, status=400)
        token, _ = Token.objects.get_or_create(user=user)
        return Response({"token": token.key, "user": s.UserSerializer(user).data})


class LogoutView(APIView):
    def post(self, request):
        Token.objects.filter(user=request.user).delete()
        return Response(status=204)


class MeView(generics.RetrieveUpdateAPIView):
    serializer_class = s.UserSerializer

    def get_object(self):
        return self.request.user


class ContactViewSet(viewsets.ModelViewSet):
    serializer_class = s.ContactSerializer

    def get_queryset(self):
        return self.request.user.contacts.all()

    # Only one contact is called during an SOS: choosing a new one clears the others.
    def _one_caller(self, contact):
        if contact.call_on_sos:
            self.request.user.contacts.exclude(pk=contact.pk).update(call_on_sos=False)

    def perform_create(self, serializer):
        self._one_caller(serializer.save(user=self.request.user))

    def perform_update(self, serializer):
        self._one_caller(serializer.save())


class DeviceViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.UpdateModelMixin,
                    mixins.DestroyModelMixin, viewsets.GenericViewSet):
    serializer_class = s.DeviceSerializer

    def get_queryset(self):
        return Device.objects.filter(owner=self.request.user)

    def perform_destroy(self, instance):
        instance.owner = None
        instance.save(update_fields=["owner", "updated_at"])
        instance.regenerate_pairing_code()  # ready for the next phone straight away

    @action(detail=False, methods=["post"])
    def pair(self, request):
        code = str(request.data.get("pairing_code", "")).strip()
        if len(code) != 6:
            return Response({"detail": "Enter the 6-digit code shown or spoken by the glasses."}, status=400)
        device = Device.objects.filter(pairing_code=code).first()
        if not device:
            return Response({"detail": "Pairing code not found. Restart the device to get a new code."}, status=404)
        device.owner = request.user
        device.pairing_code = ""
        device.save(update_fields=["owner", "pairing_code", "updated_at"])
        device.commands.create(command="speak", payload={"text": "Glasses paired successfully."})
        record_event(request.user, Event.Kind.DEVICE, f"{device.name} paired", source="device", device=device)
        return Response(self.get_serializer(device).data)

    @action(detail=True, methods=["get", "post"])
    def commands(self, request, pk=None):
        device = self.get_object()
        if request.method == "GET":
            return Response(s.CommandSerializer(device.commands.order_by("-created_at")[:30], many=True).data)
        ser = s.CommandSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        ser.save(device=device)
        return Response(ser.data, status=201)

    @action(detail=True, methods=["get"])
    def telemetry(self, request, pk=None):
        device = self.get_object()
        limit = min(int(request.query_params.get("limit", 60)), 500)
        return Response(s.TelemetrySerializer(device.telemetry.all()[:limit], many=True).data)


def image_from_request(request):
    upload = request.FILES.get("image")
    if upload:
        return upload
    raw = request.data.get("image_b64")
    if not raw:
        return None
    if "," in raw[:100]:
        raw = raw.split(",", 1)[1]
    try:
        buf = io.BytesIO(base64.b64decode(raw))
    except (binascii.Error, ValueError):
        return None
    buf.name = "frame.jpg"
    return buf


class VisionView(APIView):
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def post(self, request, task):
        if task not in VisionResult.Task.values:
            return Response({"detail": "Unknown task."}, status=404)
        camera_id = request.data.get("camera_id")
        if task == "walk" and camera_id:
            return Response({"detail": "Walking guidance uses the phone or glasses camera."}, status=400)
        if task == "walk":
            image = image_from_request(request)
            if not image:
                return Response({"detail": "Send an image as 'image' file or 'image_b64' text."}, status=400)
            try:
                out = run_walk(request.user, image, source=request.data.get("source", "phone"))
            except OSError:
                return Response({"detail": "The image could not be read. Try again."}, status=400)
            return Response({"task": "walk", "speak": out["summary"], **out})
        try:
            if camera_id:
                camera = get_object_or_404(WifiCamera, pk=camera_id, user=request.user)
                result, out = camera_vision(request.user, camera, task)
            else:
                image = image_from_request(request)
                if not image:
                    return Response({"detail": "Send an image as 'image' file or 'image_b64' text."}, status=400)
                result, out = run_vision(request.user, image, task, source=request.data.get("source", "phone"))
        except CameraError as exc:
            if camera_id:
                WifiCamera.objects.filter(pk=camera_id).update(last_error=str(exc)[:255])
            return Response({"detail": str(exc)}, status=502)
        except VisionUnavailable as exc:
            return Response({"detail": str(exc)}, status=503)
        except OSError:
            return Response({"detail": "The image could not be read. Try again."}, status=400)
        data = s.VisionSerializer(result, context={"request": request}).data
        data["speak"] = out["summary"]
        data["extra"] = {k: out[k] for k in ("colors", "light", "brightness", "denomination", "people") if k in out}
        return Response(data)


class CustomModelView(APIView):
    """Admins upload a model trained in Colab (best.pt): footpath hazards, walkable path or currency notes.
    Used at once, no restart. GET shows what is installed."""
    permission_classes = [IsAdminUser]
    parser_classes = [MultiPartParser]

    def get(self, request, kind="footpath"):
        from .hotmodel import MODELS
        if kind not in MODELS:
            return Response({"detail": "Unknown model."}, status=404)
        return Response(MODELS[kind].status())

    def post(self, request, kind="footpath"):
        import os
        import tempfile

        from .hotmodel import KINDS, MODELS
        if kind not in MODELS:
            return Response({"detail": "Unknown model."}, status=404)
        upload = request.FILES.get("file")
        if not upload or not upload.name.endswith(".pt"):
            return Response({"detail": "Send the model as a .pt file in the 'file' field."}, status=400)
        target = MODELS[kind].path
        target.parent.mkdir(exist_ok=True)
        fd, tmp = tempfile.mkstemp(suffix=".pt", dir=target.parent)
        with os.fdopen(fd, "wb") as f:
            for chunk in upload.chunks():
                f.write(chunk)
        try:
            from ultralytics import YOLO
            names = set(YOLO(tmp).names.values())
        except Exception as exc:
            os.unlink(tmp)
            return Response({"detail": f"Not a YOLO model: {exc}"}, status=400)
        if not names & KINDS[kind]:
            os.unlink(tmp)
            return Response({"detail": f"Unexpected classes {sorted(names)} for the {kind} model; "
                                       "train it with models_colab.ipynb."}, status=400)
        os.replace(tmp, target)
        return Response(MODELS[kind].status(), status=201)


class VisionHistoryViewSet(Limited, mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.DestroyModelMixin,
                           viewsets.GenericViewSet):
    serializer_class = s.VisionSerializer

    def get_queryset(self):
        qs = self.request.user.vision_results.all()
        task = self.request.query_params.get("task")
        return self.limited(qs.filter(task=task) if task else qs)


class LocationViewSet(Limited, mixins.ListModelMixin, mixins.CreateModelMixin, viewsets.GenericViewSet):
    serializer_class = s.LocationSerializer

    def get_queryset(self):
        qs = self.request.user.locations.all()
        hours = self.request.query_params.get("hours")
        if hours:
            qs = qs.filter(created_at__gte=timezone.now() - timedelta(hours=float(hours)))
        return self.limited(qs)

    def perform_create(self, serializer):
        point = serializer.save(user=self.request.user)
        SOSAlert.objects.filter(user=self.request.user, status=SOSAlert.Status.ACTIVE).update(
            latitude=point.latitude, longitude=point.longitude, updated_at=timezone.now()
        )

    @action(detail=False)
    def latest(self, request):
        point = request.user.locations.first()
        return Response(self.get_serializer(point).data if point else None)


class EventViewSet(Limited, mixins.ListModelMixin, mixins.CreateModelMixin, mixins.RetrieveModelMixin,
                   viewsets.GenericViewSet):
    serializer_class = s.EventSerializer

    def get_queryset(self):
        qs = self.request.user.events.select_related("device")
        params = self.request.query_params
        if params.get("since_id"):
            qs = qs.filter(id__gt=params["since_id"]).order_by("id")
        if params.get("kind"):
            qs = qs.filter(kind__in=params["kind"].split(","))
        if params.get("source"):
            qs = qs.filter(source=params["source"])
        return self.limited(qs)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    @action(detail=True, methods=["post"])
    def ack(self, request, pk=None):
        event = get_object_or_404(Event, pk=pk, user=request.user)
        event.acknowledged = True
        event.save(update_fields=["acknowledged", "updated_at"])
        return Response({"ok": True})

    @action(detail=False, methods=["post"])
    def ack_all(self, request):
        n = request.user.events.filter(acknowledged=False).update(acknowledged=True)
        return Response({"updated": n})


class SOSViewSet(Limited, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = s.SOSSerializer

    def get_queryset(self):
        return self.limited(self.request.user.sos_alerts.all())

    def get_object(self):
        return get_object_or_404(SOSAlert, pk=self.kwargs["pk"], user=self.request.user)

    def create(self, request):
        d = request.data
        alert, created = trigger_sos(
            request.user, trigger=d.get("trigger", "app"), latitude=float_or_none(d.get("latitude")),
            longitude=float_or_none(d.get("longitude")), address=d.get("address", ""), note=d.get("note", ""),
            request=request,
        )
        data = self.get_serializer(alert).data
        data["created"] = created
        data["message"] = sos_message(alert, request)
        data["contacts"] = s.ContactSerializer(request.user.contacts.all(), many=True).data
        return Response(data, status=201 if created else 200)

    @action(detail=False)
    def active(self, request):
        alert = request.user.sos_alerts.filter(status=SOSAlert.Status.ACTIVE).first()
        return Response(self.get_serializer(alert).data if alert else None)

    def _close(self, request, new_status, text):
        alert = self.get_object()
        if alert.status == SOSAlert.Status.ACTIVE:
            alert.status = new_status
            alert.resolved_at = timezone.now()
            alert.save(update_fields=["status", "resolved_at", "updated_at"])
            record_event(request.user, Event.Kind.SOS, text, Event.Severity.INFO, device=alert.device)
            for device in request.user.devices.all():
                device.commands.create(command="sos_clear")
        return Response(self.get_serializer(alert).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        return self._close(request, SOSAlert.Status.CANCELLED, "SOS cancelled - user is safe")

    @action(detail=True, methods=["post"])
    def resolve(self, request, pk=None):
        return self._close(request, SOSAlert.Status.RESOLVED, "SOS resolved")

    # The phone takes 5 photos after an SOS (right away, then every 30 s) for the family view.
    @action(detail=True, methods=["post"], parser_classes=[JSONParser, MultiPartParser, FormParser])
    def photo(self, request, pk=None):
        alert = self.get_object()
        upload = image_from_request(request)
        if upload is None:
            return Response({"detail": "Send an image."}, status=400)
        n = alert.photos.count() + 1
        if n > 5:
            return Response({"detail": "This alert already has 5 photos."}, status=409)
        result = VisionResult(user=request.user, sos=alert, task=VisionResult.Task.SOS,
                              summary=f"SOS photo {n} of 5", source=request.data.get("source", "phone"))
        result.image.save(f"sos-{n}.jpg", ContentFile(upload.read()), save=True)
        return Response({"id": result.id, "number": n}, status=201)


@api_view(["GET"])
def dashboard(request):
    user = request.user
    today = timezone.localtime().replace(hour=0, minute=0, second=0, microsecond=0)
    device = user.devices.order_by("-last_seen").first()
    alert = user.sos_alerts.filter(status=SOSAlert.Status.ACTIVE).first()
    point = user.locations.first()
    events_today = user.events.filter(created_at__gte=today)
    return Response({
        "user": s.UserSerializer(user).data,
        "device": s.DeviceSerializer(device).data if device else None,
        "active_sos": s.SOSSerializer(alert, context={"request": request}).data if alert else None,
        "location": s.LocationSerializer(point).data if point else None,
        "today": {
            "detections": events_today.filter(kind="detection").count(),
            "texts_read": events_today.filter(kind="ocr").count(),
            "obstacles": events_today.filter(kind="obstacle").count(),
            "falls": events_today.filter(kind="fall").count(),
            "sos": events_today.filter(kind="sos").count(),
        },
        "unread": user.events.filter(acknowledged=False, severity__in=["warning", "critical"]).count(),
        "contacts": user.contacts.count(),
        "recent": s.EventSerializer(user.events.all()[:8], many=True).data,
    })


class DeviceAPIView(APIView):
    authentication_classes = [DeviceKeyAuthentication]
    permission_classes = [IsDevice]

    @property
    def device(self):
        return self.request.auth


@api_view(["POST"])
@authentication_classes([DeviceKeyAuthentication])
@permission_classes([AllowAny])
def device_register(request):
    ser = s.DeviceRegisterSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    d = ser.validated_data
    device = Device.objects.filter(device_id=d["device_id"]).first()
    if device and request.auth != device:
        return Response({"detail": "Device already registered. Send its X-Device-Key to re-register."}, status=409)
    if not device:
        device = Device.objects.create(device_id=d["device_id"], name=d.get("name") or "Smart Glasses")
    device.firmware = d.get("firmware", device.firmware)
    device.capabilities = d.get("capabilities", device.capabilities)
    device.last_seen = timezone.now()
    device.ip_address = client_ip(request)
    device.save()
    code = "" if device.owner_id else device.regenerate_pairing_code()
    return Response({
        "device_id": device.device_id,
        "api_key": device.api_key,
        "paired": bool(device.owner_id),
        "pairing_code": code,
        "settings": device_settings(device),
    })


class DeviceTelemetryView(DeviceAPIView):
    def post(self, request):
        ingest_telemetry(self.device, request.data, client_ip(request))
        owner = self.device.owner
        # The sensor board sends skip_commands so it doesn't take commands meant for the camera board.
        take = owner and not request.data.get("skip_commands")
        return Response({
            "paired": bool(owner),
            "pairing_code": self.device.pairing_code,
            "commands": s.CommandSerializer(pending_commands(self.device), many=True).data if take else [],
            "settings": device_settings(self.device),
            "sos_active": bool(owner and owner.sos_alerts.filter(status="active").exists()),
        })


class DeviceEventView(DeviceAPIView):
    def post(self, request):
        ser = s.DeviceEventSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        d = ser.validated_data
        device, user = self.device, self.device.owner
        if not user:
            return Response({"detail": "Device not paired."}, status=409)
        lat = device.latitude if device.gps_fix else None
        lng = device.longitude if device.gps_fix else None
        kind = d["type"]
        if kind == "sos":
            trigger = d.get("data", {}).get("trigger", "device_button")
            alert, _ = trigger_sos(user, trigger=trigger, latitude=lat, longitude=lng, device=device, request=request)
            return Response({"ok": True, "alert": str(alert.id)})
        if kind == "sos_cancel":
            alert = user.sos_alerts.filter(status="active").first()
            if alert:
                alert.status, alert.resolved_at = SOSAlert.Status.CANCELLED, timezone.now()
                alert.save()
                record_event(user, Event.Kind.SOS, "SOS cancelled from glasses", source="device", device=device)
            return Response({"ok": True})
        mapping = {
            "fall": (Event.Kind.FALL, Event.Severity.CRITICAL, "Fall detected by glasses"),
            "button": (Event.Kind.BUTTON, Event.Severity.INFO, f"{d.get('button', 'Button')} pressed"),
            "obstacle": (Event.Kind.OBSTACLE, Event.Severity.WARNING, "Obstacle ahead"),
            "info": (Event.Kind.DEVICE, Event.Severity.INFO, "Device message"),
        }
        ek, sev, default = mapping[kind]
        event = record_event(user, ek, d.get("message") or default, sev, source="device", device=device,
                             data=d.get("data", {}), latitude=lat, longitude=lng)
        return Response({"ok": True, "event": event.id})


class DeviceFrameView(DeviceAPIView):
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        image = request.FILES.get("image")
        task = request.data.get("task", "detect")
        if not image or task not in VisionResult.Task.values:
            return Response({"detail": "Send 'image' and task=walk|detect|ocr|scene."}, status=400)
        user = self.device.owner
        if task == "walk":
            commands = s.CommandSerializer(pending_commands(self.device), many=True).data if user else []
            if not glasses_wanted(user):  # nobody is walking with the glasses right now: skip the model
                return Response({"stream": False, "commands": commands})
            out = run_walk(user, image, source="device", device=self.device)
            return Response({"stream": True, "commands": commands, "speak": out["summary"], "level": out["level"],
                             "key": out["key"], "hazard": out["hazard"], "latency_ms": out["latency_ms"]})
        try:
            result, out = run_vision(user, image, task, source="device", device=self.device)
        except VisionUnavailable as exc:
            return Response({"detail": str(exc), "speak": "Vision service is not available."}, status=503)
        return Response({
            "id": result.id if result.pk else None,
            "speak": out["summary"],
            "hazard": out.get("hazard", False),
            "objects": out.get("objects", []),
            "text": out.get("text", ""),
            "latency_ms": out["latency_ms"],
        })


class DevicePollView(DeviceAPIView):
    """Camera board, while idle: should it stream walk frames, and any commands for it."""
    def get(self, request):
        user = self.device.owner
        return Response({
            "paired": bool(user),
            "pairing_code": "" if user else self.device.pairing_code,
            "stream": glasses_wanted(user),
            "commands": s.CommandSerializer(pending_commands(self.device), many=True).data if user else [],
        })


@api_view(["GET"])
def device_live(request):
    """Phone, during walking guidance with glasses: latest camera result fused with the LiDAR."""
    return Response(glasses_live(request.user))


@api_view(["GET"])
def device_live_frame(request):
    """Phone: the latest glasses camera frame as a JPEG (204 when the glasses are not streaming)."""
    jpeg = glasses_frame(request.user)
    if not jpeg:
        return HttpResponse(status=204)
    resp = HttpResponse(jpeg, content_type="image/jpeg")
    resp["Cache-Control"] = "no-store"
    return resp


class DeviceCommandView(DeviceAPIView):
    def get(self, request):
        return Response(s.CommandSerializer(pending_commands(self.device), many=True).data)

    def post(self, request, pk):
        cmd = get_object_or_404(DeviceCommand, pk=pk, device=self.device)
        cmd.status = request.data.get("status", "done")
        cmd.result = request.data.get("result", {})
        cmd.save(update_fields=["status", "result", "updated_at"])
        return Response({"ok": True})


def _track_payload(alert):
    profile = getattr(alert.user, "profile", None)
    point = alert.user.locations.filter(created_at__gte=alert.created_at).first()
    lat = point.latitude if point else alert.latitude
    lng = point.longitude if point else alert.longitude
    trail = list(alert.user.locations.filter(created_at__gte=alert.created_at)[:200]
                 .values_list("latitude", "longitude"))
    return {
        "name": (profile and profile.full_name) or alert.user.username,
        "phone": profile.phone if profile else "",
        "blood_group": profile.blood_group if profile else "",
        "medical_notes": profile.medical_notes if profile else "",
        "status": alert.status,
        "trigger": alert.get_trigger_display(),
        "created_at": alert.created_at,
        "updated_at": point.created_at if point else alert.updated_at,
        "latitude": lat,
        "longitude": lng,
        "trail": trail[::-1],
    }


@api_view(["GET"])
@permission_classes([AllowAny])
@authentication_classes([])
def track_api(request, token):
    alert = get_object_or_404(SOSAlert, share_token=token)
    return Response(_track_payload(alert))


def track_page(request, token):
    alert = get_object_or_404(SOSAlert, share_token=token)
    return render(request, "core/track.html", {"alert": alert, "data": _track_payload(alert), "token": token})


class CameraViewSet(viewsets.ModelViewSet):
    serializer_class = s.CameraSerializer

    def get_queryset(self):
        return self.request.user.cameras.all()

    def _default(self, cam):
        if cam.is_default or self.request.user.cameras.count() == 1:
            self.request.user.cameras.exclude(pk=cam.pk).update(is_default=False)
            if not cam.is_default:
                cam.is_default = True
                cam.save(update_fields=["is_default"])

    def perform_create(self, serializer):
        self._default(serializer.save(user=self.request.user))

    def perform_update(self, serializer):
        self._default(serializer.save())

    @action(detail=True)
    def snapshot(self, request, pk=None):
        cam = self.get_object()
        try:
            frame = fetch_snapshot(cam, timeout=4)
        except CameraError as exc:
            cam.last_error = str(exc)[:255]
            cam.save(update_fields=["last_error"])
            return Response({"detail": str(exc)}, status=502)
        cam.last_ok, cam.last_error = timezone.now(), ""
        cam.save(update_fields=["last_ok", "last_error"])
        if cam.rotate:
            from io import BytesIO
            from .vision import load_image
            buf = BytesIO()
            load_image(frame, rotate=cam.rotate).save(buf, "JPEG", quality=80)
            data = buf.getvalue()
        else:
            data = frame.getvalue()
        resp = HttpResponse(data, content_type="image/jpeg")
        resp["Cache-Control"] = "no-store"
        return resp


class PersonViewSet(mixins.ListModelMixin, mixins.DestroyModelMixin, mixins.RetrieveModelMixin,
                    viewsets.GenericViewSet):
    serializer_class = s.PersonSerializer
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def get_queryset(self):
        return self.request.user.known_people.all()

    def _embedding(self, request):
        from .analysis import faces
        from .vision import load_image
        camera_id = request.data.get("camera_id")
        if camera_id:
            cam = get_object_or_404(WifiCamera, pk=camera_id, user=request.user)
            image = fetch_snapshot(cam)
        else:
            image = image_from_request(request)
        if not image:
            raise CameraError("Send a photo of the face.")
        img = load_image(image)
        emb = faces.enroll(img)
        if emb is None:
            raise CameraError("No face found. Use a clear, front-facing photo in good light.")
        image.seek(0)
        return emb, image

    def create(self, request):
        name = (request.data.get("name") or "").strip()
        if not name:
            return Response({"detail": "Enter the person's name."}, status=400)
        try:
            emb, image = self._embedding(request)
        except CameraError as exc:
            return Response({"detail": str(exc)}, status=400)
        person = KnownPerson(user=request.user, name=name, relation=request.data.get("relation", ""), embeddings=[emb])
        from django.core.files.base import ContentFile
        person.photo.save(f"{name.lower().replace(' ', '_')}.jpg", ContentFile(image.read()), save=False)
        person.save()
        return Response(self.get_serializer(person).data, status=201)

    @action(detail=True, methods=["post"])
    def add_photo(self, request, pk=None):
        person = self.get_object()
        try:
            emb, _ = self._embedding(request)
        except CameraError as exc:
            return Response({"detail": str(exc)}, status=400)
        person.embeddings = (person.embeddings + [emb])[-8:]
        person.save(update_fields=["embeddings", "updated_at"])
        return Response(self.get_serializer(person).data)


CAMERA_BUTTONS = {"describe": "detect", "detect": "detect", "read": "ocr", "ocr": "ocr", "money": "money",
                  "color": "color", "people": "people"}


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def camera_hook(request):
    cam = WifiCamera.objects.filter(token=request.headers.get("X-Camera-Token", "")).select_related("user").first()
    if not cam:
        return Response({"detail": "Unknown camera token."}, status=401)
    button = str(request.data.get("button", "describe")).lower()
    if button == "sos":
        alert, _ = trigger_sos(cam.user, trigger="device_button", request=request)
        return Response({"ok": True, "speak": "Emergency alert sent.", "alert": str(alert.id)})
    task = CAMERA_BUTTONS.get(button)
    if not task:
        return Response({"detail": f"Unknown button '{button}'."}, status=400)
    try:
        _, out = camera_vision(cam.user, cam, task)
    except CameraError as exc:
        return Response({"detail": str(exc)}, status=502)
    except VisionUnavailable as exc:
        return Response({"detail": str(exc)}, status=503)
    return Response({"ok": True, "speak": out["summary"]})


class CareLinkView(APIView):
    def get(self, request):
        from .services import public_url
        return Response({"url": public_url(request, f"/care/{request.user.profile.care_token}/")})

    def post(self, request):
        from .models import new_share_token
        profile = request.user.profile
        profile.care_token = new_share_token()
        profile.save(update_fields=["care_token"])
        return self.get(request)


@api_view(["GET"])
@authentication_classes([])
@permission_classes([AllowAny])
def care_api(request, token):
    profile = get_object_or_404(Profile, care_token=token)
    return Response(care_payload(profile.user, request))


def care_page(request, token):
    profile = get_object_or_404(Profile, care_token=token)
    return render(request, "core/care.html", {"token": token, "name": profile.full_name or profile.user.username})
