"""Live walking guidance: is it safe to move forward on the footpath?

Each frame is judged on its own and kept cheap (~0.1-0.3 s on CPU):
- a small YOLO model at low resolution, no depth model;
- distance from where an object touches the ground (camera held at chest height),
  falling back to its apparent size;
- a walking corridor about one body-width wide, projected into the image;
- footpath hazards (braille blocks, curbs, steps, potholes, open drains, speed bumps, bollards,
  zebra crossings, railings, walls, trees, low branches, other obstacles) from models/footpath.pt;
- anything else covering the footpath, from the walkable-surface segmentation models/path.pt;
  both trained with training/models_colab.ipynb and uploaded to /api/models/<name>/;
- without it, braille blocks come from models/tactile.pt or a colour + texture detector.
"""
import logging
import math
import threading
import time
from pathlib import Path

import numpy as np
from django.conf import settings

log = logging.getLogger("core")

OBSTACLES = {
    "person", "bicycle", "car", "motorcycle", "bus", "truck", "train", "dog", "horse", "cow", "cat",
    "bench", "chair", "fire hydrant", "parking meter", "potted plant", "suitcase", "skateboard",
    "umbrella", "dining table", "couch", "bed", "toilet", "refrigerator", "stop sign",
}
VEHICLES = {"car", "motorcycle", "bus", "truck", "train", "bicycle"}
SIGNALS = {"traffic light", "stop sign"}

HEIGHT_M = {
    "person": 1.7, "bicycle": 1.0, "car": 1.5, "motorcycle": 1.1, "bus": 3.0, "truck": 3.0, "train": 3.5,
    "dog": 0.5, "cat": 0.3, "horse": 1.6, "cow": 1.4, "bench": 0.8, "chair": 0.9, "fire hydrant": 0.7,
    "parking meter": 1.3, "potted plant": 0.6, "suitcase": 0.65, "dining table": 0.75, "couch": 0.85,
}

CAM_HEIGHT_M = 1.3      # phone at chest height
VFOV = math.radians(62)  # portrait phone camera, vertical
HFOV = math.radians(48)
CORRIDOR_HALF_M = 0.5    # half of a person's walking width, plus margin
STOP_M = 1.6
CAUTION_M = 4.0
VEHICLE_STOP_M = 3.5


def _ground_distance(y_bottom):
    """Distance to the point where the object meets the ground, camera level at chest height."""
    angle = (y_bottom - 0.5) * VFOV
    if angle <= math.radians(1.5):
        return None
    return CAM_HEIGHT_M / math.tan(angle)


def _size_distance(label, box_h):
    real = HEIGHT_M.get(label)
    if not real or box_h < 0.02:
        return None
    return real / (2 * math.tan(VFOV / 2) * box_h)


def _lateral_m(x, dist):
    return (x - 0.5) * 2 * math.tan(HFOV / 2) * dist


def _side(cx):
    return "on your left" if cx < 0.38 else "on your right" if cx > 0.62 else "ahead"


def _fmt(d):
    if d < 1:
        return "less than a meter"
    return f"{round(d)} meter{'s' if round(d) != 1 else ''}"


def _light_color(img, box):
    """Red / green for a traffic light box, from the brightest saturated pixels."""
    import cv2
    w, h = img.size
    x1, y1, x2, y2 = int(box[0] * w), int(box[1] * h), int(box[2] * w), int(box[3] * h)
    crop = np.array(img)[max(y1, 0):y2, max(x1, 0):x2]
    if crop.size < 30:
        return None
    hsv = cv2.cvtColor(crop, cv2.COLOR_RGB2HSV)
    lit = (hsv[..., 1] > 90) & (hsv[..., 2] > 150)
    if lit.sum() < 6:
        return None
    hue = hsv[..., 0][lit]
    red = ((hue < 10) | (hue > 165)).sum()
    green = ((hue > 45) & (hue < 95)).sum()
    if max(red, green) < 0.4 * lit.sum():
        return None
    return "red" if red > green else "green"


class TactileDetector:
    """Finds tactile paving in the lower part of the frame.

    kind "guide" = raised bars (follow them), "warning" = raised dots (stop: crossing, steps, platform edge).
    """

    def __init__(self):
        self.path = Path(settings.BASE_DIR) / "models" / "tactile.pt"
        self._model = None
        self._tried = False

    def model(self):
        if not self._tried:
            self._tried = True
            if self.path.exists():
                try:
                    from ultralytics import YOLO
                    self._model = YOLO(str(self.path))
                    log.info("Loaded tactile paving model %s", self.path.name)
                except Exception as exc:
                    log.warning("Tactile model failed to load: %s", exc)
        return self._model

    def detect(self, img):
        model = self.model()
        return self._detect_model(model, img) if model else self._detect_cv(img)

    @staticmethod
    def _detect_model(model, img):
        res = model.predict(img, imgsz=416, conf=0.4, verbose=False)[0]
        best = None
        for box, conf, cls in zip(res.boxes.xyxyn.tolist(), res.boxes.conf.tolist(), res.boxes.cls.tolist()):
            name = res.names[int(cls)].lower()
            kind = "warning" if any(k in name for k in ("warn", "dot", "stop", "attention")) else "guide"
            if best is None or box[3] > best["box"][3]:
                best = {"kind": kind, "box": [round(v, 4) for v in box], "confidence": round(conf, 3), "method": "model"}
        return best

    @staticmethod
    def _detect_cv(img):
        import cv2
        arr = np.array(img)
        h, w = arr.shape[:2]
        top = int(h * 0.45)
        roi = arr[top:]
        hsv = cv2.cvtColor(roi, cv2.COLOR_RGB2HSV)
        mask = cv2.inRange(hsv, (14, 90, 90), (38, 255, 255))
        k = max(3, w // 80) | 1
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (k * 3, k * 3)))
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, k)))
        n, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
        if n < 2:
            return None
        idx = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        x, y, bw, bh, area = stats[idx]
        if area < 0.04 * mask.size or bw < w * 0.08 or bh < h * 0.06 or area / (bw * bh) < 0.35:
            return None
        region = labels == idx

        # Texture: bars give one dominant gradient direction, dots give many.
        gray = cv2.cvtColor(roi, cv2.COLOR_RGB2GRAY).astype(np.float32)
        gray = cv2.GaussianBlur(gray, (3, 3), 0)
        gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        inner = cv2.erode(region.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
        if inner.sum() < 200:
            return None
        jxx, jyy, jxy = (gx * gx)[inner].mean(), (gy * gy)[inner].mean(), (gx * gy)[inner].mean()
        energy = jxx + jyy
        if energy < 60:  # flat yellow paint, a kerb line or a wall: no raised pattern
            return None
        coherence = math.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / energy
        kind = "guide" if coherence > 0.3 else "warning"
        box = [x / w, (y + top) / h, (x + bw) / w, (y + bh + top) / h]
        return {"kind": kind, "box": [round(v, 4) for v in box], "confidence": round(min(1.0, area / mask.size * 3), 3),
                "texture": round(float(coherence), 3), "method": "color+texture"}


# Footpath model classes -> (spoken name, stop within m, caution within m). Tactile classes handled apart.
GROUND = {
    "open_drain": ("Open drain", 3.0, 7.0),
    "pothole": ("Pothole", 2.5, 6.0),
    "stairs": ("Steps", 2.5, 6.0),
    "curb": ("Curb", 1.2, 4.0),
    "barrier": ("Barrier", STOP_M, CAUTION_M),
    "bollard": ("Pole", STOP_M, CAUTION_M),
    "speed_bump": ("Speed bump", 0, 4.0),
    "railing": ("Railing", STOP_M, CAUTION_M),
    "wall": ("Wall", STOP_M, CAUTION_M),
    "tree": ("Tree", STOP_M, CAUTION_M),
    "obstacle": ("Obstacle", STOP_M, CAUTION_M),
    "branch": ("Low branch", STOP_M, CAUTION_M),
}
GROUND_HALF_M = 0.7  # ground hazards: a little wider than the body corridor, feet drift
EDGES = {"railing", "wall"}  # often run along the side of the path rather than across it
EDGE_NEAR_M = 1.2            # side railing/wall this close to the body centre: say so
OVERHEAD = {"branch"}
HEAD_M = 1.8                 # assumed height of the lowest point of an overhanging branch


def _overhead_distance(y_bottom):
    """Distance to something hanging at head height whose lowest point is at y_bottom (above the horizon)."""
    angle = (0.5 - y_bottom) * VFOV
    if angle <= math.radians(1):
        return None
    return (HEAD_M - CAM_HEIGHT_M) / math.tan(angle)


class FootpathDetector:
    """Custom YOLO model for things on the footpath that COCO does not know."""

    def __init__(self):
        from .hotmodel import footpath_model
        self.hot = footpath_model

    def model(self):
        return self.hot.get()

    def status(self):
        return self.hot.status()

    def detect(self, img, imgsz):
        """Returns (hazards, tactile) or None when no model is installed."""
        model = self.model()
        if not model:
            return None
        res = model.predict(img, imgsz=imgsz, conf=0.4, verbose=False)[0]
        hazards, tactile = [], None
        for box, conf, cls in zip(res.boxes.xyxyn.tolist(), res.boxes.conf.tolist(), res.boxes.cls.tolist()):
            label = res.names[int(cls)]
            box = [round(v, 4) for v in box]
            if label.startswith("tactile"):
                kind = "warning" if "warn" in label else "guide"
                # Warning blocks win over guide blocks, then the nearest.
                if tactile is None or (kind, box[3]) > (tactile["kind"], tactile["box"][3]):
                    tactile = {"kind": kind, "box": box, "confidence": round(conf, 3), "method": "footpath"}
                continue
            hazards.append(self.place(label, conf, box))
        hazards.sort(key=lambda o: o["distance_m"])
        return hazards, tactile

    @staticmethod
    def place(label, conf, box):
        x1, y1, x2, y2 = box
        if label in OVERHEAD and y2 < 0.5:
            dist = _overhead_distance(y2) or 10.0
        else:
            dist = 0.8 if y2 > 0.97 else (_ground_distance(y2) or 10.0)
        left, right = _lateral_m(x1, dist), _lateral_m(x2, dist)
        in_path = left < GROUND_HALF_M and right > -GROUND_HALF_M
        along = None
        if label in EDGES and (x1 < 0.03 or x2 > 0.97) and not (x1 < 0.03 and x2 > 0.97):
            # Touches one side of the frame: it runs along that side. Its near end is out of view,
            # so measure the gap from its inner edge instead of treating the whole box as in front.
            along = "left" if x1 < 0.03 else "right"
            inner = right if along == "left" else -left
            in_path = inner > GROUND_HALF_M + 0.3  # reaches well past the middle: it bends across the way
            dist = min(dist, 2.0)
            along = along if abs(inner) < EDGE_NEAR_M or in_path else None
        return {
            "label": label, "confidence": round(conf, 3), "box": box, "distance_m": round(dist, 1),
            "side": _side((x1 + x2) / 2), "lateral_m": [round(left, 2), round(right, 2)],
            "in_path": in_path, "along": along,
        }


class PathDetector:
    """Segmentation of the walkable surface (models/path.pt). Whatever covers the walking corridor and is
    not footpath or road is an obstacle, whether or not any detector knows its name: a fallen branch, a
    pile of bricks, a parked cart, a railing across the way."""

    BLOCKED = 0.45   # share of the corridor row that is not walkable
    ROWS = 64

    def __init__(self):
        from .hotmodel import path_model
        self.hot = path_model

    def detect(self, img):
        model = self.hot.get()
        if not model:
            return None
        res = model.predict(img, imgsz=320, conf=0.3, retina_masks=False, verbose=False)[0]
        if res.masks is None:
            return None
        import cv2
        masks = res.masks.data.cpu().numpy() > 0.5
        walk = masks.any(axis=0).astype(np.uint8)
        # Letterbox padding: masks.data covers the padded square; crop to the image's aspect.
        mh, mw = walk.shape
        w, h = img.size
        scale = min(mw / w, mh / h)
        pw, ph = int(round(w * scale)), int(round(h * scale))
        x0, y0 = (mw - pw) // 2, (mh - ph) // 2
        walk = walk[y0:y0 + ph, x0:x0 + pw]
        walk = cv2.resize(walk, (48, self.ROWS), interpolation=cv2.INTER_NEAREST).astype(bool)
        return self.blocked(walk)

    @classmethod
    def blocked(cls, walk):
        """walk: bool grid (rows x cols) of walkable pixels. Nearest blocked distance in the corridor, or None."""
        rows, cols = walk.shape

        def corridor(r):
            y = (r + 0.5) / rows
            d = _ground_distance(y)
            if d is None:
                return None, None
            half = CORRIDOR_HALF_M / (2 * math.tan(HFOV / 2) * d)
            a, b = int(max(0, (0.5 - half) * cols)), int(min(cols, math.ceil((0.5 + half) * cols)))
            return d, walk[r, a:max(b, a + 1)]

        # The user must be standing on something walkable, otherwise there is no path to judge.
        base = [corridor(r)[1] for r in range(rows - max(2, rows // 12), rows)]
        if np.mean([c.mean() for c in base]) < 0.5:
            return None
        run = 0
        for r in range(rows - 1, -1, -1):
            d, cells = corridor(r)
            if d is None or d > CAUTION_M:
                break
            if 1 - cells.mean() >= cls.BLOCKED:
                run += 1
                if run >= 2:
                    return {"distance_m": round(d, 1), "row": round((r + 0.5) / rows, 3)}
            else:
                run = 0
        return None


class WalkGuide:
    def __init__(self):
        self.cfg = settings.VISION
        self._lock = threading.Lock()
        self._model = None
        self.tactile = TactileDetector()
        self.footpath = FootpathDetector()
        self.path = PathDetector()

    def model(self):
        if self._model is None:
            from ultralytics import YOLO
            self._model = YOLO(self.cfg["WALK_MODEL"])
            log.info("Loaded walk model %s", self.cfg["WALK_MODEL"])
        return self._model

    def objects(self, img):
        res = self.model().predict(img, conf=0.35, imgsz=self.cfg["WALK_IMGSZ"], device=self.cfg["DEVICE"], verbose=False)[0]
        out = []
        for box, conf, cls in zip(res.boxes.xyxyn.tolist(), res.boxes.conf.tolist(), res.boxes.cls.tolist()):
            label = res.names[int(cls)]
            if label not in OBSTACLES and label not in SIGNALS:
                continue
            x1, y1, x2, y2 = box
            cut = y2 > 0.97  # bottom outside the frame: it is right in front of us
            dist = _ground_distance(y2) if not cut else None
            size = _size_distance(label, y2 - y1)
            if dist is None or (size and size < dist * 0.5):
                dist = size if not cut else min(size or 1.0, 1.0)
            if dist is None:
                dist = 1.0 if cut else 8.0
            left, right = _lateral_m(x1, dist), _lateral_m(x2, dist)
            in_path = label in OBSTACLES and left < CORRIDOR_HALF_M and right > -CORRIDOR_HALF_M
            out.append({
                "label": label, "confidence": round(conf, 3), "box": [round(v, 4) for v in box],
                "distance_m": round(dist, 1), "side": _side((x1 + x2) / 2), "in_path": in_path,
                "lateral_m": [round(left, 2), round(right, 2)],
                "proximity": "very close" if dist < STOP_M else "near" if dist < CAUTION_M else "far",
            })
        out.sort(key=lambda o: o["distance_m"])
        return out

    @staticmethod
    def _escape(objs, blocker):
        """Which way to step around the blocker: the side with more free room."""
        def room(sign):
            edge = blocker["lateral_m"][1] if sign > 0 else blocker["lateral_m"][0]
            near = [o for o in objs if o is not blocker and o["distance_m"] < blocker["distance_m"] + 2 and o["label"] in OBSTACLES]
            gaps = [o["lateral_m"][0] - edge if sign > 0 else edge - o["lateral_m"][1] for o in near]
            return min([g for g in gaps if g > 0] or [3.0])
        center = sum(blocker["lateral_m"]) / 2
        r, l = room(1), room(-1)
        # Stepping right means passing the obstacle's right edge; prefer the shorter move when room is equal.
        if abs(r - l) < 0.5:
            return "right" if center < 0 else "left"
        return "right" if r > l else "left"

    @staticmethod
    def _ground(hazards):
        """Most urgent footpath hazard in the walking path: (hazard, level, sentence) or None."""
        best = None
        for h in hazards:
            if h["label"] not in GROUND or not h["in_path"]:
                continue
            name, stop_m, caution_m = GROUND[h["label"]]
            d = h["distance_m"]
            if d < stop_m:
                level = "stop"
                msg = f"Stop. {name} right in front."
            elif d < caution_m:
                level = "caution"
                msg = f"{name} ahead, {_fmt(d)}."
            else:
                continue
            if h["label"] in ("stairs", "curb"):
                msg += " Step carefully."
            elif h["label"] in OVERHEAD:
                msg = f"{'Stop. ' if level == 'stop' else ''}Low branch at head height, {_fmt(d)}. Duck or go around."
            elif h["label"] in ("open_drain", "pothole", "barrier", "bollard", "railing", "wall", "tree", "obstacle"):
                way = "left" if sum(h["lateral_m"]) > 0 else "right"
                msg += f" Go around on the {way}."
            rank = (level == "stop", -d)
            if best is None or rank > best[0]:
                best = (rank, h, level, msg)
        return best[1:] if best else None

    def guide(self, img):
        start = time.perf_counter()
        with self._lock:
            objs = self.objects(img)
            found = self.footpath.detect(img, self.cfg["WALK_IMGSZ"])
            hazards, tactile = found if found else ([], self.tactile.detect(img))
            try:
                blocked = self.path.detect(img)
            except Exception as exc:
                log.warning("Path model failed: %s", exc)
                blocked = None
        path = [o for o in objs if o["in_path"]]
        blocker = path[0] if path else None
        vehicles = [o for o in objs if o["label"] in VEHICLES and o["distance_m"] < VEHICLE_STOP_M and not o["in_path"]]
        signal = next((o for o in objs if o["label"] in SIGNALS and o["distance_m"] < 15), None)

        level, parts, key = "clear", [], ["clear"]
        if blocker and (blocker["distance_m"] < STOP_M or (blocker["label"] in VEHICLES and blocker["distance_m"] < VEHICLE_STOP_M)):
            level = "stop"
            way = self._escape(objs, blocker)
            parts.append(f"Stop. {blocker['label'].capitalize()} right in front. Step {way}.")
            key = ["stop", blocker["label"], way]
        elif blocker and blocker["distance_m"] < CAUTION_M:
            level = "caution"
            way = self._escape(objs, blocker)
            parts.append(f"{blocker['label'].capitalize()} ahead, {_fmt(blocker['distance_m'])}. Keep {way}.")
            key = ["caution", blocker["label"], way]
        ground = self._ground(hazards)
        if ground:
            g, glevel, msg = ground
            if glevel == "stop" or level == "clear":
                level = "stop" if "stop" in (level, glevel) else glevel
            if glevel == "stop":
                parts.insert(0, msg)
            else:
                parts.append(msg)
            key += [glevel, g["label"]]
        reported = [o["distance_m"] for o in path] + [h["distance_m"] for h in hazards if h["in_path"]]
        if blocked and not any(abs(d - blocked["distance_m"]) < 1.5 for d in reported):
            # Something the detectors have no name for is covering the footpath.
            if level == "clear":
                level = "caution"
            parts.append(f"Something on the path ahead, {_fmt(blocked['distance_m'])}. Slow down.")
            key += ["blocked"]
        edge = next((h for h in hazards if h.get("along") and not h["in_path"]), None)
        if edge:
            other = "right" if edge["along"] == "left" else "left"
            parts.append(f"{GROUND[edge['label']][0]} close on your {edge['along']}. Keep {other}.")
            if level == "clear":
                level = "caution"
            key += ["edge", edge["label"], edge["along"]]
        crossing = next((h for h in hazards if h["label"] == "crosswalk" and h["distance_m"] < 8), None)
        if crossing:
            parts.append("Zebra crossing ahead.")
            key += ["crosswalk"]

        if vehicles:
            v = vehicles[0]
            if level == "clear":
                level = "caution"
            parts.append(f"{v['label'].capitalize()} close {v['side']}.")
            key += ["veh", v["label"], v["side"]]

        if tactile:
            if tactile["kind"] == "warning":
                parts.append("Warning blocks ahead. Slow down, there may be a crossing or steps.")
                if level == "clear":
                    level = "caution"
            else:
                cx = (tactile["box"][0] + tactile["box"][2]) / 2
                where = "ahead" if 0.35 <= cx <= 0.65 else "to your left" if cx < 0.35 else "to your right"
                parts.append(f"Guide blocks {where}. Follow them.")
            key += ["tactile", tactile["kind"]]

        if signal:
            if signal["label"] == "traffic light":
                color = _light_color(img, signal["box"])
                signal["color"] = color
                parts.append(f"Traffic light ahead{', ' + color if color else ''}." + (" Wait." if color == "red" else ""))
                key += ["light", color or ""]
            else:
                parts.append("Stop sign ahead.")
                key += ["stopsign"]

        if level == "clear" and not parts:
            parts.append("Path clear. Keep going.")
        elif level == "clear":
            parts.insert(0, "Path clear.")

        w, h = img.size
        return {
            "level": level,
            "summary": " ".join(parts),
            "key": "|".join(key),
            "hazard": level == "stop",
            "objects": objs,
            "tactile": tactile,
            "hazards": hazards,
            "blocked": blocked,
            "width": w,
            "height": h,
            "latency_ms": int((time.perf_counter() - start) * 1000),
        }

    def warmup(self):
        from PIL import Image
        self.guide(Image.new("RGB", (360, 480), "gray"))


walker = WalkGuide()
