import base64
import io
from unittest.mock import patch

from django.test import TestCase
from PIL import Image
from rest_framework.test import APIClient

from .models import Device, Event, SOSAlert

FAKE = {
    "objects": [{"label": "person", "hazard": True, "distance_m": 0.8}],
    "summary": "Caution! person very close ahead.",
    "hazard": True,
    "width": 64,
    "height": 48,
    "latency_ms": 5,
}


def jpeg():
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), "white").save(buf, "JPEG")
    buf.seek(0)
    buf.name = "frame.jpg"
    return buf


class FlowTests(TestCase):
    def setUp(self):
        self.c = APIClient()
        r = self.c.post("/api/auth/register/", {"username": "asha", "password": "secret12", "full_name": "Asha"},
                        format="json")
        self.assertEqual(r.status_code, 201)
        self.c.credentials(HTTP_AUTHORIZATION=f"Token {r.data['token']}")

    def test_login_and_profile(self):
        r = APIClient().post("/api/auth/login/", {"username": "asha", "password": "secret12"}, format="json")
        self.assertIn("token", r.data)
        r = self.c.patch("/api/auth/me/", {"profile": {"mode": "device", "blood_group": "O+"}}, format="json")
        self.assertEqual(r.data["profile"]["mode"], "device")

    def test_contacts_and_sos(self):
        self.c.post("/api/contacts/", {"name": "Ravi", "phone": "+911234567890"}, format="json")
        r = self.c.post("/api/sos/", {"latitude": 12.97, "longitude": 77.59, "trigger": "fall"}, format="json")
        self.assertEqual(r.status_code, 201)
        self.assertIn("maps.google.com", r.data["message"])
        self.assertEqual(len(r.data["contacts"]), 1)
        again = self.c.post("/api/sos/", {}, format="json")
        self.assertEqual(again.status_code, 200)
        page = self.c.get(f"/track/{r.data['share_token']}/")
        self.assertContains(page, "EMERGENCY")
        self.c.post("/api/locations/", {"latitude": 12.98, "longitude": 77.6}, format="json")
        track = APIClient().get(f"/api/track/{r.data['share_token']}/")
        self.assertEqual(track.data["latitude"], 12.98)
        self.c.post(f"/api/sos/{r.data['id']}/cancel/")
        self.assertEqual(SOSAlert.objects.get().status, "cancelled")

    @patch("core.services.engine.run", return_value=FAKE)
    def test_vision(self, _):
        r = self.c.post("/api/vision/detect/", {"image": jpeg()}, format="multipart")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.data["hazard"])
        self.assertEqual(r.data["speak"], FAKE["summary"])
        self.assertEqual(self.c.get("/api/vision/history/").data[0]["task"], "detect")
        self.assertEqual(Event.objects.filter(kind="detection", severity="warning").count(), 1)

    @patch("core.services.engine.run", return_value=FAKE)
    def test_device_flow(self, _):
        dev = APIClient()
        r = dev.post("/api/device/register/", {"device_id": "cm4-001", "name": "Glasses"}, format="json")
        key, code = r.data["api_key"], r.data["pairing_code"]
        self.assertEqual(len(code), 6)
        self.assertEqual(dev.post("/api/device/register/", {"device_id": "cm4-001"}, format="json").status_code, 409)
        dev.credentials(HTTP_X_DEVICE_KEY=key)

        r = dev.post("/api/device/telemetry/", {"battery_percent": 80}, format="json")
        self.assertFalse(r.data["paired"])
        r = self.c.post("/api/devices/pair/", {"pairing_code": code}, format="json")
        self.assertEqual(r.status_code, 200)
        device_pk = r.data["id"]

        r = dev.post("/api/device/telemetry/", {
            "battery_percent": 10, "distance_cm": 50,
            "gps": {"fix": True, "lat": 12.9, "lng": 77.5, "satellites": 7},
        }, format="json")
        self.assertTrue(r.data["paired"])
        self.assertEqual(r.data["commands"][0]["command"], "speak")
        kinds = set(Event.objects.values_list("kind", flat=True))
        self.assertTrue({"battery", "obstacle", "device"} <= kinds)

        self.c.post(f"/api/devices/{device_pk}/commands/", {"command": "detect"}, format="json")
        cmds = dev.get("/api/device/commands/").data
        self.assertEqual(cmds[0]["command"], "detect")
        dev.post(f"/api/device/commands/{cmds[0]['id']}/", {"status": "done"}, format="json")

        r = dev.post("/api/device/frame/", {"image": jpeg(), "task": "detect"}, format="multipart")
        self.assertEqual(r.data["speak"], FAKE["summary"])

        dev.post("/api/device/event/", {"type": "fall"}, format="json")
        r = dev.post("/api/device/event/", {"type": "sos", "data": {"trigger": "device_fall"}}, format="json")
        alert = SOSAlert.objects.get(pk=r.data["alert"])
        self.assertEqual((alert.trigger, alert.latitude), ("device_fall", 12.9))

        dash = self.c.get("/api/dashboard/").data
        self.assertEqual(dash["today"]["falls"], 1)
        self.assertTrue(dash["device"]["is_online"])
        since = self.c.get("/api/events/", {"since_id": 0}).data
        self.assertGreater(len(since), 4)
        self.assertEqual(Device.objects.get().owner.username, "asha")

    def test_glasses_live_walk_and_lidar(self):
        from .services import _live
        _live.clear()
        dev = APIClient()
        r = dev.post("/api/device/register/", {"device_id": "esp32-glasses"}, format="json")
        dev.credentials(HTTP_X_DEVICE_KEY=r.data["api_key"])
        self.c.post("/api/devices/pair/", {"pairing_code": r.data["pairing_code"]}, format="json")
        # Nobody watching: the camera board is told to idle and the model doesn't run.
        self.assertFalse(dev.get("/api/device/poll/").data["stream"])
        r = dev.post("/api/device/frame/", {"image": jpeg(), "task": "walk"}, format="multipart")
        self.assertFalse(r.data["stream"])
        self.assertFalse(self.c.get("/api/device/live/").data["camera"])
        self.assertEqual(self.c.get("/api/device/live/frame/").status_code, 204)
        self.assertTrue(dev.get("/api/device/poll/").data["stream"])
        walk = {"level": "caution", "summary": "Chair ahead, 2 meters. Keep left.", "key": "caution|chair|left",
                "hazard": False, "objects": [{"label": "chair", "distance_m": 2.0, "in_path": True}],
                "latency_ms": 9, "width": 64, "height": 48, "tactile": None}
        with patch("core.walk.walker.guide", return_value=walk):
            r = dev.post("/api/device/frame/", {"image": jpeg(), "task": "walk"}, format="multipart")
        self.assertTrue(r.data["stream"])
        live = self.c.get("/api/device/live/").data
        self.assertEqual((live["level"], live["speak"]), ("caution", walk["summary"]))
        self.assertTrue(live["frame"])
        frame = self.c.get("/api/device/live/frame/")
        self.assertEqual((frame.status_code, frame["Content-Type"]), (200, "image/jpeg"))
        self.assertEqual(frame.content, jpeg().read())
        r = dev.post("/api/device/telemetry/", {"distance_cm": 50, "skip_commands": True}, format="json")
        self.assertEqual(r.data["commands"], [])  # commands are left for the camera board
        live = self.c.get("/api/device/live/").data
        self.assertEqual((live["level"], live["speak"]), ("stop", "Stop. Chair 0.5 meters ahead."))
        self.c.post(f"/api/devices/{Device.objects.get().pk}/commands/", {"command": "beep"}, format="json")
        dev.post("/api/device/telemetry/", {"skip_commands": True}, format="json")
        self.assertEqual(dev.get("/api/device/poll/").data["commands"][0]["command"], "beep")

    @patch("core.services.engine.run", return_value=FAKE)
    def test_vision_base64_and_places(self, _):
        b64 = base64.b64encode(jpeg().read()).decode()
        r = self.c.post("/api/vision/ocr/", {"image_b64": b64, "source": "phone"}, format="json")
        self.assertEqual(r.status_code, 200)
        bad = self.c.post("/api/vision/ocr/", {"image_b64": "not-an-image"}, format="json")
        self.assertEqual(bad.status_code, 400)
        r = self.c.post("/api/places/", {"name": "Home", "kind": "home", "latitude": 12.9, "longitude": 77.5},
                        format="json")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(self.c.get("/api/places/").data[0]["name"], "Home")
        self.assertEqual(self.c.get("/api/health/").data["user"], "asha")

    def test_requires_auth(self):
        self.assertEqual(APIClient().get("/api/dashboard/").status_code, 401)
        self.assertEqual(APIClient().get("/api/health/").status_code, 200)


class SOSExtrasTests(TestCase):
    def setUp(self):
        self.c = APIClient()
        r = self.c.post("/api/auth/register/", {"username": "dev", "password": "secret12"}, format="json")
        self.c.credentials(HTTP_AUTHORIZATION=f"Token {r.data['token']}")

    def test_only_one_contact_is_called(self):
        a = self.c.post("/api/contacts/", {"name": "A", "phone": "1", "call_on_sos": True}, format="json").data
        b = self.c.post("/api/contacts/", {"name": "B", "phone": "2", "call_on_sos": True}, format="json").data
        calls = {c["id"]: c["call_on_sos"] for c in self.c.get("/api/contacts/").data}
        self.assertEqual(calls, {a["id"]: False, b["id"]: True})
        self.c.patch(f"/api/contacts/{a['id']}/", {"call_on_sos": True}, format="json")
        calls = {c["id"]: c["call_on_sos"] for c in self.c.get("/api/contacts/").data}
        self.assertEqual(calls, {a["id"]: True, b["id"]: False})

    def test_sos_photos_and_family_feed(self):
        self.c.post("/api/locations/", {"latitude": 12.9, "longitude": 77.6}, format="json")
        self.c.post("/api/locations/", {"latitude": 12.91, "longitude": 77.61}, format="json")
        self.c.post("/api/events/", {"kind": "detection", "message": "Cat ahead"}, format="json")
        alert = self.c.post("/api/sos/", {"latitude": 12.9, "longitude": 77.6}, format="json").data
        for n in range(1, 6):
            r = self.c.post(f"/api/sos/{alert['id']}/photo/", {"image": jpeg()}, format="multipart")
            self.assertEqual(r.data["number"], n)
        r = self.c.post(f"/api/sos/{alert['id']}/photo/", {"image": jpeg()}, format="multipart")
        self.assertEqual(r.status_code, 409)
        link = self.c.get("/api/care-link/").data["url"]
        data = APIClient().get(f"/api/care/{link.rstrip('/').split('/')[-1]}/").data
        self.assertEqual(data["vision"][0]["task"], "SOS photo")
        kinds = [a["kind"] for a in data["activity"]]
        self.assertEqual(kinds.count("location"), 1)  # two points in the same hour -> one ping
        self.assertIn("sos", kinds)
        self.assertNotIn("detection", kinds)


class PlatformTests(TestCase):
    def setUp(self):
        self.c = APIClient()
        r = self.c.post("/api/auth/register/", {"username": "meera", "password": "secret12"}, format="json")
        self.c.credentials(HTTP_AUTHORIZATION=f"Token {r.data['token']}")

    def frame(self):
        buf = jpeg()
        buf.name = "camera.jpg"
        return buf

    @patch("core.services.engine.run", return_value=FAKE)
    def test_wifi_camera_flow(self, _):
        r = self.c.post("/api/cameras/", {"name": "ESP32 glasses", "kind": "esp32", "url": "http://10.0.0.9"},
                        format="json")
        self.assertEqual(r.status_code, 201)
        self.assertTrue(r.data["is_default"])
        self.assertEqual(r.data["snapshot_url"], "http://10.0.0.9/capture")
        cam_id, token = r.data["id"], r.data["token"]
        with patch("core.views.fetch_snapshot", side_effect=lambda *a, **k: self.frame()):
            snap = self.c.get(f"/api/cameras/{cam_id}/snapshot/")
            self.assertEqual(snap["Content-Type"], "image/jpeg")
        with patch("core.cameras.fetch_snapshot", side_effect=lambda *a, **k: self.frame()):
            r = self.c.post("/api/vision/detect/", {"camera_id": cam_id}, format="json")
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.data["source"], "camera")
            hook = APIClient()
            r = hook.post("/api/camera/hook/", {"button": "read"}, format="json", HTTP_X_CAMERA_TOKEN=token)
            self.assertEqual(r.data["speak"], FAKE["summary"])
        r = APIClient().post("/api/camera/hook/", {"button": "sos"}, format="json", HTTP_X_CAMERA_TOKEN=token)
        self.assertIn("alert", r.data)
        self.assertEqual(APIClient().post("/api/camera/hook/", {}, HTTP_X_CAMERA_TOKEN="bad").status_code, 401)
        r = self.c.post("/api/vision/detect/", {"camera_id": cam_id}, format="json")
        self.assertEqual(r.status_code, 502)

    def test_known_people(self):
        with patch("core.analysis.faces.enroll", return_value=[0.1] * 128):
            r = self.c.post("/api/people/", {"name": "Ravi", "relation": "Brother", "image": jpeg()},
                            format="multipart")
            self.assertEqual(r.status_code, 201)
            self.assertEqual(r.data["samples"], 1)
            r = self.c.post(f"/api/people/{r.data['id']}/add_photo/", {"image": jpeg()}, format="multipart")
            self.assertEqual(r.data["samples"], 2)
        with patch("core.analysis.faces.enroll", return_value=None):
            r = self.c.post("/api/people/", {"name": "X", "image": jpeg()}, format="multipart")
            self.assertEqual(r.status_code, 400)

    def test_family_dashboard(self):
        link = self.c.get("/api/care-link/").data["url"]
        token = link.rstrip("/").split("/")[-1]
        self.c.post("/api/locations/", {"latitude": 12.9, "longitude": 77.6}, format="json")
        data = APIClient().get(f"/api/care/{token}/").data
        self.assertEqual(data["location"]["lat"], 12.9)
        self.assertContains(APIClient().get(f"/care/{token}/"), "Family view")
        new = self.c.post("/api/care-link/").data["url"]
        self.assertNotEqual(new, link)
        self.assertEqual(APIClient().get(f"/api/care/{token}/").status_code, 404)


class RealFaceTests(TestCase):
    def test_people_output_is_json_safe(self):
        import json
        from .analysis import faces
        try:
            faces.load()
        except Exception:
            self.skipTest("face models not available offline")
        from .vision import engine
        img = Image.new("RGB", (320, 240), "white")
        json.dumps(engine.run("people", img, known=[]))


WALK_STOP = {"level": "stop", "summary": "Stop. Person right in front. Step left.", "key": "stop|person|left",
             "hazard": True, "objects": [], "tactile": None, "width": 64, "height": 48, "latency_ms": 5}


class WalkTests(TestCase):
    def setUp(self):
        self.c = APIClient()
        r = self.c.post("/api/auth/register/", {"username": "ravi", "password": "secret12"}, format="json")
        self.c.credentials(HTTP_AUTHORIZATION=f"Token {r.data['token']}")

    @patch("core.walk.walker.guide", return_value=WALK_STOP)
    def test_walk_frame(self, _):
        b64 = base64.b64encode(jpeg().read()).decode()
        r = self.c.post("/api/vision/walk/", {"image_b64": b64}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["level"], "stop")
        self.assertIn("Step left", r.data["speak"])
        # Repeated identical frames are not stored again.
        self.c.post("/api/vision/walk/", {"image_b64": b64}, format="json")
        self.assertEqual(self.c.get("/api/vision/history/?task=walk").data.__len__(), 1)

    def test_tactile_cv(self):
        import cv2
        import numpy as np
        from .walk import TactileDetector
        a = np.full((640, 480, 3), 120, np.uint8)
        a[330:, 120:360] = (225, 190, 20)
        for j in range(130, 360, 26):
            cv2.rectangle(a, (j, 330), (j + 10, 640), (150, 120, 0), -1)
        self.assertEqual(TactileDetector._detect_cv(Image.fromarray(a))["kind"], "guide")
        self.assertIsNone(TactileDetector._detect_cv(Image.new("RGB", (480, 640), "gray")))


class FootpathTests(TestCase):
    def test_ground_hazard_levels(self):
        from .walk import WalkGuide
        drain = {"label": "open_drain", "distance_m": 2.0, "in_path": True, "lateral_m": [0.1, 0.6]}
        hazard, level, msg = WalkGuide._ground([drain])
        self.assertEqual(level, "stop")
        self.assertIn("Open drain", msg)
        self.assertIn("left", msg)
        steps = {"label": "stairs", "distance_m": 4.5, "in_path": True, "lateral_m": [-0.4, 0.4]}
        self.assertEqual(WalkGuide._ground([steps])[1], "caution")
        self.assertIsNone(WalkGuide._ground([{**steps, "in_path": False}]))
        self.assertIsNone(WalkGuide._ground([{**steps, "distance_m": 9.0}]))

    def test_branch_railing_and_unknown_obstacle(self):
        import numpy as np
        from .walk import FootpathDetector, PathDetector, WalkGuide
        branch = FootpathDetector.place("branch", 0.8, [0.35, 0.05, 0.7, 0.3])
        self.assertTrue(branch["in_path"])
        self.assertIn("head height", WalkGuide._ground([branch])[2])
        side = FootpathDetector.place("railing", 0.8, [0.0, 0.5, 0.3, 0.95])
        self.assertFalse(side["in_path"])
        self.assertEqual(side["along"], "left")
        across = FootpathDetector.place("railing", 0.8, [0.1, 0.6, 0.9, 0.85])
        self.assertTrue(across["in_path"])
        walk = np.ones((64, 48), bool)
        self.assertIsNone(PathDetector.blocked(walk))
        walk[50:56, 18:30] = False  # a heap of something in the middle of the footpath
        found = PathDetector.blocked(walk)
        self.assertTrue(found and found["distance_m"] < 4)
        self.assertIsNone(PathDetector.blocked(np.zeros((64, 48), bool)))  # not standing on a path

    def test_model_upload_needs_admin(self):
        from django.contrib.auth.models import User
        from django.core.files.uploadedfile import SimpleUploadedFile
        c = APIClient()
        c.force_authenticate(User.objects.create_user("u", password="x"))
        self.assertEqual(c.get("/api/models/footpath/").status_code, 403)
        c.force_authenticate(User.objects.create_superuser("a", password="x"))
        r = c.post("/api/models/footpath/", {"file": SimpleUploadedFile("best.pt", b"junk")}, format="multipart")
        self.assertEqual(r.status_code, 400)
        self.assertFalse(c.get("/api/models/currency/").data["loaded"])
        self.assertEqual(c.get("/api/models/nope/").status_code, 404)


OSRM = {"code": "Ok", "routes": [{"distance": 120.4, "duration": 90, "geometry": {"coordinates": [[77.0, 28.0], [77.001, 28.0]]},
        "legs": [{"steps": [
            {"maneuver": {"type": "depart", "bearing_after": 90, "location": [77.0, 28.0]}, "name": "MG Road", "distance": 80},
            {"maneuver": {"type": "turn", "modifier": "left", "location": [77.0008, 28.0]}, "name": "Park Lane", "distance": 40},
            {"maneuver": {"type": "arrive", "modifier": "right", "location": [77.001, 28.0]}, "name": "", "distance": 0},
        ]}]}]}


class RouteTests(TestCase):
    def setUp(self):
        self.c = APIClient()
        r = self.c.post("/api/auth/register/", {"username": "ravi", "password": "secret12"}, format="json")
        self.c.credentials(HTTP_AUTHORIZATION=f"Token {r.data['token']}")

    @patch("core.routing.requests.get")
    def test_route_steps_are_spoken(self, get):
        get.return_value.json.return_value = OSRM
        r = self.c.get("/api/route/?from=28.0,77.0&to=28.0,77.001")
        self.assertEqual(r.status_code, 200)
        self.assertEqual([s["text"] for s in r.data["steps"]],
                         ["Head east on MG Road", "Turn left onto Park Lane", "You have arrived on your right"])
        self.assertEqual(r.data["path"][0], [28.0, 77.0])

    def test_route_needs_points(self):
        self.assertEqual(self.c.get("/api/route/?from=abc").status_code, 400)

    @patch("core.routing.requests.get")
    def test_place_search(self, get):
        get.return_value.json.return_value = [{"lat": "28.6", "lon": "77.2", "name": "India Gate", "display_name": "India Gate, Delhi"}]
        r = self.c.get("/api/places/search/?q=india+gate&near=28.6,77.21")
        self.assertEqual(r.data[0]["name"], "India Gate")
        self.assertLess(r.data[0]["distance_m"], 2000)
