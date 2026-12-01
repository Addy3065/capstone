import logging
import math
import re
import threading
import urllib.request
from collections import Counter
from pathlib import Path

import numpy as np
from django.conf import settings

log = logging.getLogger("core")

COLORS = {
    "black": (20, 20, 20), "dark grey": (70, 70, 70), "grey": (128, 128, 128), "light grey": (190, 190, 190),
    "white": (245, 245, 245), "red": (200, 30, 30), "dark red": (120, 15, 20), "pink": (240, 140, 170),
    "orange": (240, 130, 30), "brown": (120, 75, 40), "beige": (220, 200, 160), "yellow": (240, 220, 40),
    "olive": (128, 128, 30), "light green": (140, 220, 120), "green": (40, 150, 60), "dark green": (20, 80, 35),
    "teal": (20, 130, 130), "cyan": (60, 210, 220), "light blue": (140, 190, 240), "blue": (40, 80, 200),
    "navy blue": (20, 30, 90), "purple": (120, 50, 160), "violet": (170, 110, 210), "maroon": (110, 20, 50),
    "gold": (210, 170, 60), "cream": (250, 240, 210), "magenta": (210, 40, 160),
}

NOTE_COLORS = {
    10: "brown", 20: "olive", 50: "cyan", 100: "violet", 200: "yellow", 500: "grey", 2000: "magenta",
}


def _to_lab(rgb):
    import cv2
    arr = np.uint8([[list(rgb)]])
    return cv2.cvtColor(arr, cv2.COLOR_RGB2LAB)[0, 0].astype(float)


_PALETTE = None


def name_color(rgb):
    global _PALETTE
    if _PALETTE is None:
        _PALETTE = {name: _to_lab(v) for name, v in COLORS.items()}
    lab = _to_lab(rgb)
    return min(_PALETTE, key=lambda n: np.linalg.norm(_PALETTE[n] - lab))


def light_level(arr):
    v = float(arr.max(axis=2).mean())
    if v < 45:
        return "very dark", v
    if v < 90:
        return "dim", v
    if v < 190:
        return "normal", v
    return "bright", v


def dominant_colors(arr, k=3):
    import cv2
    h, w = arr.shape[:2]
    crop = arr[int(h * 0.3):int(h * 0.7), int(w * 0.3):int(w * 0.7)]
    small = cv2.resize(crop, (64, 64), interpolation=cv2.INTER_AREA).reshape(-1, 3).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0)
    _, labels, centers = cv2.kmeans(small, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
    counts = Counter(labels.flatten().tolist())
    out = []
    for idx, n in counts.most_common():
        rgb = tuple(int(c) for c in centers[idx])
        out.append({"name": name_color(rgb), "rgb": rgb, "share": round(n / len(labels), 2)})
    merged = {}
    for c in out:
        merged.setdefault(c["name"], {**c, "share": 0})["share"] += c["share"]
    return sorted(merged.values(), key=lambda c: -c["share"])


def analyze_color(img):
    arr = np.array(img)
    colors = dominant_colors(arr)
    level, value = light_level(arr)
    main = colors[0]["name"]
    others = [c["name"] for c in colors[1:] if c["share"] >= 0.2]
    text = f"Mostly {main}"
    if others:
        text += f", with some {' and '.join(others)}"
    text += f". The light is {level}."
    return {"colors": colors, "light": level, "brightness": round(value), "summary": text}


DENOMS = [2000, 500, 200, 100, 50, 20, 10]


def analyze_money(ocr_text, img):
    text = ocr_text.upper().replace("O", "0").replace("S", "5")
    numbers = [int(n) for n in re.findall(r"(?<!\d)(\d{2,4})(?!\d)", text)]
    votes = Counter(n for n in numbers if n in DENOMS)
    words = ocr_text.upper()
    is_note = any(w in words for w in ("RESERVE", "BANK", "INDIA", "RUPEES", "GUARANTEED", "GOVERNOR", "₹"))
    color = dominant_colors(np.array(img), k=3)[0]["name"]
    for denom, note_color in NOTE_COLORS.items():
        if note_color in color and votes:
            votes[denom] += 0.5
    if not votes:
        hint = " It looks like a bank note, but the value is not visible." if is_note else ""
        return {"denomination": None, "summary": f"Could not recognise the note.{hint} Hold it flat, fully in view, in good light."}
    denom, score = votes.most_common(1)[0]
    sure = score >= 2 or is_note
    summary = f"{denom} rupee note." if sure else f"Possibly a {denom} rupee note. Please check again."
    return {"denomination": denom, "confident": sure, "summary": summary, "votes": dict(votes)}


def detect_notes(img, conf=0.45):
    """Bank notes from the trained currency model (models/currency.pt, old and new designs).
    None when the model is not installed or sees no note, so the caller falls back to OCR."""
    from .hotmodel import currency_model
    model = currency_model.get()
    if not model:
        return None
    res = model.predict(img, imgsz=640, conf=conf, verbose=False)[0]
    notes = []
    for box, c, cls in zip(res.boxes.xyxyn.tolist(), res.boxes.conf.tolist(), res.boxes.cls.tolist()):
        if not res.names[int(cls)].isdigit():
            continue
        # The same note detected twice (front pattern and number): keep the more confident one.
        if any(_iou(box, n["box"]) > 0.5 for n in notes):
            continue
        notes.append({"value": int(res.names[int(cls)]), "confidence": round(c, 3), "box": [round(v, 4) for v in box]})
    if not notes:
        return None
    notes.sort(key=lambda n: -n["confidence"])
    best = notes[0]
    sure = best["confidence"] >= 0.6
    if len(notes) == 1:
        summary = f"{best['value']} rupee note." if sure else f"Possibly a {best['value']} rupee note. Please check again."
    else:
        values = sorted((n["value"] for n in notes), reverse=True)
        summary = f"{len(values)} notes: {', '.join(map(str, values))}. Total {sum(values)} rupees."
    return {"denomination": best["value"], "confident": sure, "summary": summary, "notes": notes,
            "method": "model"}


def _iou(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union else 0


FACE_MODELS = {
    "yunet": "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    "sface": "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
}
MATCH_THRESHOLD = 0.36


class FaceEngine:
    def __init__(self):
        self.dir = Path(settings.BASE_DIR) / "models"
        self._lock = threading.Lock()
        self._det = None
        self._rec = None

    def _file(self, key):
        path = self.dir / Path(FACE_MODELS[key]).name
        if not path.exists():
            self.dir.mkdir(exist_ok=True)
            log.info("Downloading %s", path.name)
            urllib.request.urlretrieve(FACE_MODELS[key], path)
        return str(path)

    def load(self):
        import cv2
        if self._det is None:
            self._det = cv2.FaceDetectorYN.create(self._file("yunet"), "", (320, 320), 0.8, 0.3, 5000)
            self._rec = cv2.FaceRecognizerSF.create(self._file("sface"), "")
        return self._det, self._rec

    @property
    def loaded(self):
        return self._det is not None

    def faces(self, img):
        import cv2
        bgr = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)
        with self._lock:
            det, rec = self.load()
            h, w = bgr.shape[:2]
            det.setInputSize((w, h))
            _, found = det.detect(bgr)
            out = []
            for f in found if found is not None else []:
                aligned = rec.alignCrop(bgr, f)
                emb = rec.feature(aligned).flatten()
                x, y, fw, fh = (float(v) for v in f[:4])
                out.append({
                    "box": [round(max(x / w, 0), 4), round(max(y / h, 0), 4), round(min((x + fw) / w, 1), 4),
                            round(min((y + fh) / h, 1), 4)],
                    "embedding": emb,
                    "score": float(f[-1]),
                    "width_px": float(fw),
                })
        return out

    @staticmethod
    def match(embedding, known):
        best, best_score = None, MATCH_THRESHOLD
        e = embedding / (np.linalg.norm(embedding) or 1)
        for name, embs in known:
            for k in embs:
                k = np.asarray(k, dtype=np.float32)
                score = float(np.dot(e, k / (np.linalg.norm(k) or 1)))
                if score > best_score:
                    best, best_score = name, score
        return best, best_score

    def enroll(self, img):
        found = self.faces(img)
        if not found:
            return None
        biggest = max(found, key=lambda f: f["width_px"])
        return biggest["embedding"].astype(float).round(5).tolist()

    def people(self, img, known):
        from .vision import clock_direction
        w, h = img.size
        focal = h / (2 * math.tan(math.radians(30)))
        result = []
        for f in self.faces(img):
            name, score = self.match(f["embedding"], known) if known else (None, 0)
            cx = (f["box"][0] + f["box"][2]) / 2
            clock, side = clock_direction(cx)
            dist = 0.15 * focal / max(f["width_px"], 1)
            result.append({"name": name, "match": round(score, 2) if name else None, "box": f["box"],
                           "clock": clock, "side": side, "distance_m": round(dist, 1)})
        result.sort(key=lambda p: p["distance_m"])
        return result

    @staticmethod
    def describe(people):
        if not people:
            return "No faces found. Point the camera at people's faces."
        known = [p for p in people if p["name"]]
        unknown = len(people) - len(known)
        parts = [f"{p['name']} at {p['clock']}, about {p['distance_m']:.1f} meters" for p in known]
        if unknown:
            parts.append(f"{unknown} unknown {'person' if unknown == 1 else 'people'}")
        return ". ".join(parts) + "."


faces = FaceEngine()
