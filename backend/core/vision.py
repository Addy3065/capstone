import logging
import math
import threading
import time
from collections import defaultdict

import numpy as np
from django.conf import settings
from PIL import Image, ImageOps

log = logging.getLogger("core")

HAZARD_CLASSES = {
    "person", "bicycle", "car", "motorcycle", "bus", "truck", "train", "dog", "horse", "cow",
    "chair", "bench", "fire hydrant", "stop sign", "parking meter", "potted plant", "dining table",
    "couch", "bed", "toilet", "refrigerator", "suitcase", "skateboard",
}

TYPICAL_HEIGHT_M = {
    "person": 1.7, "bicycle": 1.0, "car": 1.5, "motorcycle": 1.1, "bus": 3.0, "truck": 3.0,
    "dog": 0.5, "cat": 0.3, "chair": 0.9, "bench": 0.8, "fire hydrant": 0.7, "stop sign": 2.2,
    "potted plant": 0.6, "dining table": 0.75, "couch": 0.85, "bottle": 0.25, "cup": 0.1,
    "laptop": 0.25, "tv": 0.6, "door": 2.0, "refrigerator": 1.8, "suitcase": 0.65, "backpack": 0.45,
}

PLURALS = {"person": "people", "bus": "buses", "couch": "couches", "bench": "benches", "knife": "knives"}


class VisionUnavailable(Exception):
    pass


def clock_direction(cx):
    hour = round(9 + cx * 6)
    hour = 12 if hour == 12 else hour % 12
    if cx < 0.35:
        side = "on your left"
    elif cx > 0.65:
        side = "on your right"
    else:
        side = "ahead"
    return f"{hour} o'clock", side


def proximity(distance_m, area):
    if distance_m is not None:
        if distance_m < 1.0:
            return "very close"
        if distance_m < 2.5:
            return "near"
        return "far"
    if area > 0.35:
        return "very close"
    if area > 0.12:
        return "near"
    return "far"


def pluralize(label, count):
    if count == 1:
        return label
    return PLURALS.get(label, label + "s")


def load_image(file_or_path, max_side=1280, rotate=0):
    img = Image.open(file_or_path)
    img = ImageOps.exif_transpose(img).convert("RGB")
    if rotate:
        img = img.rotate(-rotate, expand=True)
    if max(img.size) > max_side:
        img.thumbnail((max_side, max_side))
    return img


class VisionEngine:
    def __init__(self):
        self.cfg = settings.VISION
        self._lock = threading.Lock()
        self._detector = None
        self._depth = None
        self._depth_failed = False
        self._ocr = None
        self.loading = False

    @property
    def status(self):
        return {
            "ready": self._detector is not None,
            "loading": self.loading,
            "detector": self.cfg["DETECT_MODEL"],
            "detector_loaded": self._detector is not None,
            "depth": self.cfg["DEPTH_MODEL"] if self.cfg["ENABLE_DEPTH"] else None,
            "depth_loaded": self._depth is not None,
            "ocr_loaded": self._ocr is not None,
            "faces_loaded": self._faces().loaded,
            "ocr_langs": self.cfg["OCR_LANGS"],
        }

    def _yolo(self, weights):
        try:
            from ultralytics import YOLO
        except ImportError as exc:
            raise VisionUnavailable("Install ML packages: pip install ultralytics easyocr") from exc
        model = YOLO(weights)
        log.info("Loaded %s", weights)
        return model

    def detector(self):
        if self._detector is None:
            self._detector = self._yolo(self.cfg["DETECT_MODEL"])
        return self._detector

    def depth_model(self):
        if not self.cfg["ENABLE_DEPTH"] or self._depth_failed:
            return None
        if self._depth is None:
            try:
                self._depth = self._yolo(self.cfg["DEPTH_MODEL"])
            except Exception as exc:
                log.warning("Depth model unavailable, using size-based distance: %s", exc)
                self._depth_failed = True
        return self._depth

    def ocr_reader(self):
        if self._ocr is None:
            try:
                import easyocr
            except ImportError as exc:
                raise VisionUnavailable("Install OCR package: pip install easyocr") from exc
            self._ocr = easyocr.Reader(self.cfg["OCR_LANGS"], gpu=self.cfg["DEVICE"] != "cpu", verbose=False)
            log.info("Loaded EasyOCR %s", self.cfg["OCR_LANGS"])
        return self._ocr

    def warmup(self):
        self.loading = True
        try:
            blank = Image.new("RGB", (320, 240), "gray")
            self.detect(blank)
            self.read_text(blank)
            log.info("Vision models ready")
        except Exception as exc:
            log.error("Model warm-up failed: %s", exc)
        finally:
            self.loading = False

    def _depth_map(self, img):
        model = self.depth_model()
        if model is None:
            return None
        try:
            res = model.predict(img, device=self.cfg["DEVICE"], verbose=False)[0]
            depth = getattr(res, "depth", None)
            if depth is None:
                return None
            data = depth.data
            return data.cpu().numpy() if hasattr(data, "cpu") else np.asarray(data)
        except Exception as exc:
            log.warning("Depth inference failed: %s", exc)
            return None

    @staticmethod
    def _size_distance(label, box_h_px, img_h, vfov_deg=60.0):
        real = TYPICAL_HEIGHT_M.get(label)
        if not real or box_h_px < 8:
            return None
        focal = img_h / (2 * math.tan(math.radians(vfov_deg) / 2))
        return real * focal / box_h_px

    def detect(self, img):
        w, h = img.size
        with self._lock:
            res = self.detector().predict(
                img, conf=self.cfg["CONFIDENCE"], imgsz=self.cfg["IMG_SIZE"], device=self.cfg["DEVICE"], verbose=False
            )[0]
            depth = self._depth_map(img)

        objects = []
        names = res.names
        for box, conf, cls in zip(res.boxes.xyxy.tolist(), res.boxes.conf.tolist(), res.boxes.cls.tolist()):
            x1, y1, x2, y2 = box
            label = names[int(cls)]
            cx = (x1 + x2) / 2 / w
            area = (x2 - x1) * (y2 - y1) / (w * h)
            distance, method = None, None
            if depth is not None:
                dh, dw = depth.shape[:2]
                sx, sy = dw / w, dh / h
                bx1, bx2 = int((x1 + (x2 - x1) * 0.3) * sx), int((x2 - (x2 - x1) * 0.3) * sx)
                by1, by2 = int((y1 + (y2 - y1) * 0.3) * sy), int((y2 - (y2 - y1) * 0.3) * sy)
                patch = depth[max(by1, 0):max(by2, by1 + 1), max(bx1, 0):max(bx2, bx1 + 1)]
                if patch.size:
                    distance, method = float(np.median(patch)), "depth"
            if distance is None:
                distance = self._size_distance(label, y2 - y1, h)
                method = "size" if distance else None
            clock, side = clock_direction(cx)
            prox = proximity(distance, area)
            objects.append({
                "label": label,
                "confidence": round(conf, 3),
                "box": [round(x1 / w, 4), round(y1 / h, 4), round(x2 / w, 4), round(y2 / h, 4)],
                "clock": clock,
                "side": side,
                "area": round(area, 4),
                "distance_m": round(distance, 2) if distance else None,
                "distance_method": method,
                "proximity": prox,
                "hazard": label in HAZARD_CLASSES and prox == "very close",
            })

        objects.sort(key=lambda o: (o["distance_m"] if o["distance_m"] is not None else 99, -o["area"]))
        return {
            "objects": objects,
            "summary": self.describe(objects),
            "hazard": any(o["hazard"] for o in objects),
            "width": w,
            "height": h,
        }

    @staticmethod
    def describe(objects, limit=4):
        if not objects:
            return "No objects detected."
        groups = defaultdict(list)
        for o in objects:
            groups[o.get("name") or o["label"]].append(o)
        parts = []
        for label, items in list(groups.items())[:limit]:
            near = items[0]
            dist = f", about {near['distance_m']:.1f} meters" if near["distance_m"] else f", {near['proximity']}"
            name = label if items[0].get("name") else pluralize(label, len(items))
            prefix = f"{len(items)} {name}, nearest" if len(items) > 1 else name.capitalize()
            parts.append(f"{prefix} at {near['clock']}{dist}")
        text = ". ".join(p[0].upper() + p[1:] for p in parts) + "."
        hazards = [o for o in objects if o["hazard"]]
        if hazards:
            text = f"Caution! {hazards[0].get('name') or hazards[0]['label']} very close {hazards[0]['side']}. " + text
        return text

    def read_text(self, img):
        arr = np.array(img)
        with self._lock:
            raw = self.ocr_reader().readtext(arr, paragraph=False)
        h, w = arr.shape[:2]
        items = []
        for pts, text, conf in raw:
            if conf < 0.3 or not text.strip():
                continue
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            items.append({
                "text": text.strip(),
                "confidence": round(float(conf), 3),
                "box": [min(xs) / w, min(ys) / h, max(xs) / w, max(ys) / h],
            })

        lines = []
        for item in sorted(items, key=lambda i: (i["box"][1] + i["box"][3]) / 2):
            cy = (item["box"][1] + item["box"][3]) / 2
            hgt = item["box"][3] - item["box"][1]
            for line in lines:
                if abs(line["cy"] - cy) < max(hgt, line["h"]) * 0.6:
                    line["items"].append(item)
                    break
            else:
                lines.append({"cy": cy, "h": hgt, "items": [item]})

        text_lines = [" ".join(i["text"] for i in sorted(l["items"], key=lambda i: i["box"][0])) for l in lines]
        text = "\n".join(text_lines)
        return {
            "text": text,
            "blocks": items,
            "summary": text.replace("\n", ". ") if text else "No readable text found.",
            "width": w,
            "height": h,
        }

    @staticmethod
    def _faces():
        from .analysis import faces
        return faces

    def name_people(self, out, img, known):
        persons = [o for o in out["objects"] if o["label"] == "person"]
        if not persons or not known:
            return out
        try:
            people = self._faces().people(img, known)
        except Exception as exc:
            log.warning("Face recognition skipped: %s", exc)
            return out
        for p in people:
            if not p["name"]:
                continue
            fx, fy = (p["box"][0] + p["box"][2]) / 2, (p["box"][1] + p["box"][3]) / 2
            for o in persons:
                b = o["box"]
                if b[0] <= fx <= b[2] and b[1] <= fy <= b[3] and not o.get("name"):
                    o["name"] = p["name"]
                    break
        out["summary"] = self.describe(out["objects"])
        return out

    def run(self, task, img, known=None):
        from . import analysis
        start = time.perf_counter()
        if task == "detect":
            out = self.name_people(self.detect(img), img, known)
        elif task == "ocr":
            out = self.read_text(img)
        elif task == "color":
            out = {**analysis.analyze_color(img), "width": img.size[0], "height": img.size[1]}
        elif task == "money":
            try:
                notes = analysis.detect_notes(img)
            except Exception as exc:
                log.warning("Currency model failed: %s", exc)
                notes = None
            if notes and notes["confident"]:
                out = {"text": "", "blocks": [], **notes, "width": img.size[0], "height": img.size[1]}
            else:
                ocr = self.read_text(img)
                out = {**ocr, **analysis.analyze_money(ocr["text"], img)}
                if notes and not out.get("denomination"):
                    out.update(notes)
        elif task == "people":
            people = self._faces().people(img, known or [])
            out = {"people": people, "summary": analysis.FaceEngine.describe(people),
                   "width": img.size[0], "height": img.size[1],
                   "objects": [{"label": p["name"] or "unknown person", "box": p["box"], "clock": p["clock"],
                                "side": p["side"], "distance_m": p["distance_m"], "confidence": p["match"] or 0,
                                "proximity": proximity(p["distance_m"], 0), "hazard": False} for p in people]}
        else:
            det = self.detect(img)
            ocr = self.read_text(img)
            summary = det["summary"]
            if ocr["text"]:
                summary += f" Text says: {ocr['summary']}"
            out = {**det, "text": ocr["text"], "blocks": ocr["blocks"], "summary": summary}
        out["latency_ms"] = int((time.perf_counter() - start) * 1000)
        return out


engine = VisionEngine()
