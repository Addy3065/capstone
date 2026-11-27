"""Download public Roboflow Universe datasets and merge them into one footpath dataset (YOLO format).

Each source dataset names its classes differently ("Dotted", "stop", "warning-tile" are all warning
blocks), so every source has an explicit mapping to our classes. Unmapped classes are dropped.

Used by training/footpath_colab.ipynb; also runs locally:
  ROBOFLOW_API_KEY=... python training/footpath_data.py --out /tmp/footpath --only stairs-zqsvn
"""
import argparse
import os
import random
import re
import shutil
import zipfile
from pathlib import Path

import requests
import yaml

# Order matters: the backend reads these names (core/walk.py).
CLASSES = ["tactile_guide", "tactile_warning", "curb", "stairs", "pothole", "open_drain",
           "speed_bump", "bollard", "crosswalk"]

# workspace/project/version -> {source class name (lower-cased) -> our class}
SOURCES = {
    # Braille blocks / tactile paving
    "jin-lhvrf/detection-braille-block-xhazj/10": {
        "linear": "tactile_guide", "go": "tactile_guide", "dotted": "tactile_warning", "stop": "tactile_warning",
        "bollard": "bollard", "crosswalk": "crosswalk"},
    "raihan-aria/paving-tactile-detection/4": {"go": "tactile_guide", "stop": "tactile_warning"},
    "thesis-jjmi5/tactile-paving-detection/5": {
        "horizontal-directional-tile": "tactile_guide", "vertical-directional-tile": "tactile_guide",
        "warning-tile": "tactile_warning"},
    "yourking/braille-block-detect/3": {"braille_block": "tactile_guide"},
    "chandan-panday/navigation-zgiyv/1": {
        "line": "tactile_guide", "dot": "tactile_warning", "pathhole": "pothole", "stairs": "stairs"},
    # Curbs
    "curbs/curb-jk8ge/2": {"curb": "curb"},
    "curbstone/curb-zjoev/1": {"curb": "curb"},
    # Steps
    "tom-lai-8bp7n/stairs-i2yia/3": {"stairs": "stairs"},
    "terrain-detection-nrr58/up-down2/1": {"upstairs": "stairs", "downstairs": "stairs"},
    "jatin-sne2e/stairs-zqsvn/2": {"upstair": "stairs", "downstair": "stairs"},
    # Potholes and open drains / manholes
    "yeeun-kim-fyvoj/pothole-vhmow/18": {"pothole": "pothole"},
    "qassim-university-rgdar/open-manhole-image-dataset1/2": {"open manhole": "open_drain", "pothole": "pothole"},
    "chaitanya-kharche/drain-overflow/2": {
        "open manhole(not overflowing)": "open_drain", "open drainage(overflowing)": "open_drain",
        "open drainage(not overflowing)": "open_drain", "drainage overflow(repair)": "open_drain"},
    "obstacle-detection-b2svq/drishti-blind-navigation/1": {
        "open_drain_or_gutter": "open_drain", "zebracrossing": "crosswalk"},
    "yeotu/person-drain-bump-manhole/1": {"drain": "open_drain", "bump": "speed_bump"},
    # Indian street scenes (pothole, steps)
    "joydeep-bhattacharya-ghorv/blind-navigation-fukao/1": {
        "pothole": "pothole", "upstair": "stairs", "downstair": "stairs"},
    # Speed bumps, poles, crossings
    "road-safety/speed-bump-tonyt/3": {"speed bump": "speed_bump"},
    "images-j9esc/bollard-ff2rb/1": {"bollard": "bollard"},
    "zebra-crossing-1qzhk/zebra-crossing-awdrp/1": {"zebra crossing": "crosswalk"},
}

MAX_TRAIN = 2000       # per source, so one big dataset does not drown the rest
NEGATIVE_SHARE = 0.1   # images left with no boxes after mapping, kept as background
IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def norm(name):
    """'Open Manhole(not overflowing)', 'open-manhole-not overflowing-' -> 'open manhole not overflowing'."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", str(name).lower()).split())


def download(spec, key, dest):
    """Roboflow export in YOLOv8 format, unzipped into dest. Skips when already there."""
    if (dest / "data.yaml").exists():
        return dest
    ws, project, version = spec.split("/")
    r = requests.get(f"https://api.roboflow.com/{ws}/{project}/{version}/yolov8", params={"api_key": key}, timeout=120)
    r.raise_for_status()
    link = r.json()["export"]["link"]
    dest.mkdir(parents=True, exist_ok=True)
    archive = dest / "data.zip"
    with requests.get(link, stream=True, timeout=1200) as resp:
        resp.raise_for_status()
        with open(archive, "wb") as f:
            shutil.copyfileobj(resp.raw, f)
    zipfile.ZipFile(archive).extractall(dest)
    archive.unlink()
    return dest


def _pairs(root, split):
    images = root / split / "images"
    if not images.is_dir():
        return []
    return [(p, root / split / "labels" / (p.stem + ".txt")) for p in sorted(images.iterdir()) if p.suffix.lower() in IMG_EXT]


def _remap(label_path, names, mapping):
    lines = []
    if label_path.exists():
        for line in label_path.read_text().splitlines():
            parts = line.split()
            if len(parts) < 5:
                continue
            src = norm(names[int(parts[0])]) if int(parts[0]) < len(names) else None
            dst = mapping.get(src)
            if dst is None:
                continue
            coords = parts[1:]
            if len(coords) > 4:  # polygon -> bounding box
                xs, ys = [float(v) for v in coords[0::2]], [float(v) for v in coords[1::2]]
                x1, x2, y1, y2 = min(xs), max(xs), min(ys), max(ys)
                coords = [f"{(x1 + x2) / 2:.6f}", f"{(y1 + y2) / 2:.6f}", f"{x2 - x1:.6f}", f"{y2 - y1:.6f}"]
            lines.append(" ".join([str(CLASSES.index(dst))] + coords))
    return lines


def merge(raw_dir, out_dir, sources=SOURCES, seed=0):
    rng = random.Random(seed)
    out_dir = Path(out_dir)
    for split in ("train", "valid"):
        (out_dir / split / "images").mkdir(parents=True, exist_ok=True)
        (out_dir / split / "labels").mkdir(parents=True, exist_ok=True)
    counts = {c: 0 for c in CLASSES}
    report = []
    for i, (spec, mapping) in enumerate(sources.items()):
        root = Path(raw_dir) / spec.replace("/", "__")
        if not (root / "data.yaml").exists():
            report.append(f"{spec}: missing, skipped")
            continue
        names = yaml.safe_load((root / "data.yaml").read_text())["names"]
        names = list(names.values()) if isinstance(names, dict) else list(names)
        mapping = {norm(k): v for k, v in mapping.items()}
        train, valid = _pairs(root, "train"), _pairs(root, "valid") + _pairs(root, "test")
        rng.shuffle(train)
        if not valid:
            cut = max(1, len(train) // 10)
            valid, train = train[:cut], train[cut:]
        kept = {"train": 0, "valid": 0}
        for split, pairs, cap in (("train", train, MAX_TRAIN), ("valid", valid, MAX_TRAIN // 5)):
            for img, lab in pairs:
                if kept[split] >= cap:
                    break
                lines = _remap(lab, names, mapping)
                if not lines and rng.random() > NEGATIVE_SHARE:
                    continue
                stem = f"s{i:02d}_{img.stem}"[:150]
                shutil.copy(img, out_dir / split / "images" / (stem + img.suffix.lower()))
                (out_dir / split / "labels" / (stem + ".txt")).write_text("\n".join(lines) + ("\n" if lines else ""))
                if split == "train":
                    for line in lines:
                        counts[CLASSES[int(line.split()[0])]] += 1
                kept[split] += 1
        unmapped = sorted({norm(n) for n in names} - set(mapping))
        report.append(f"{spec}: {kept['train']} train / {kept['valid']} valid images; dropped classes {unmapped}")
    data = out_dir / "data.yaml"
    data.write_text(yaml.safe_dump({"path": str(out_dir.resolve()), "train": "train/images", "val": "valid/images",
                                    "names": dict(enumerate(CLASSES))}, sort_keys=False))
    return data, counts, report


def build(key, raw_dir, out_dir, only=None):
    sources = {k: v for k, v in SOURCES.items() if not only or any(o in k for o in only)}
    for spec in sources:
        try:
            download(spec, key, Path(raw_dir) / spec.replace("/", "__"))
            print("downloaded", spec)
        except Exception as exc:  # one dataset going private should not stop the rest
            print("FAILED", spec, exc)
    data, counts, report = merge(raw_dir, out_dir, sources)
    print("\n".join(report))
    print("training boxes per class:", counts)
    return data


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--raw", default="/tmp/footpath_raw")
    p.add_argument("--out", default="/tmp/footpath")
    p.add_argument("--only", nargs="*", help="substrings of source names to include")
    a = p.parse_args()
    build(os.environ["ROBOFLOW_API_KEY"], a.raw, a.out, a.only)
