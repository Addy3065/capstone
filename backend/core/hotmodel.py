"""Custom YOLO models trained in Colab (training/models_colab.ipynb) and uploaded by an admin.

Each lives in backend/models/<name>.pt and is reloaded when the file changes, so an upload takes effect
without a restart. Missing file = feature falls back to what worked before.
"""
import logging
from pathlib import Path

from django.conf import settings

log = logging.getLogger("core")

# name -> classes the uploaded model must contain at least one of (catches uploading the wrong file)
KINDS = {
    "footpath": {"tactile_guide", "tactile_warning", "pothole", "open_drain", "stairs", "curb", "railing", "obstacle"},
    "path": {"walkable"},
    "currency": {"10", "20", "50", "100", "200", "500", "2000"},
}


class HotModel:
    def __init__(self, name):
        self.name = name
        self._model = None
        self._mtime = None

    @property
    def path(self):
        return Path(settings.BASE_DIR) / "models" / f"{self.name}.pt"

    def get(self):
        mtime = self.path.stat().st_mtime if self.path.exists() else None
        if mtime != self._mtime:
            self._mtime, self._model = mtime, None
            if mtime:
                try:
                    from ultralytics import YOLO
                    self._model = YOLO(str(self.path))
                    log.info("Loaded %s model: %s", self.name, sorted(self._model.names.values()))
                except Exception as exc:
                    log.warning("%s model failed to load: %s", self.name, exc)
        return self._model

    def status(self):
        m = self.get()
        return {"name": self.name, "loaded": bool(m), "classes": sorted(m.names.values()) if m else [],
                "updated": self._mtime}


footpath_model = HotModel("footpath")
path_model = HotModel("path")
currency_model = HotModel("currency")
MODELS = {"footpath": footpath_model, "path": path_model, "currency": currency_model}
