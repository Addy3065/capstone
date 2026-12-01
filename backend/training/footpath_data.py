"""Download public Roboflow Universe datasets and merge them into one YOLO dataset per model.

Three models, one group each (GROUPS below):
- "footpath": boxes for footpath hazards: braille blocks, curbs, steps, potholes, drains, poles, crossings,
  plus railings/fences, walls, trees, overhanging branches and any other obstacle on the path.
- "path": segmentation of the walkable surface (footpath / road). The backend treats anything inside the
  walking corridor that is NOT walkable as an obstacle, so it warns about objects no dataset has a name for.
- "currency": boxes for Indian bank notes, old and new (Mahatma Gandhi New Series) designs, by value.

Each source names its classes differently ("Dotted", "stop", "warning-tile" are all warning blocks), so every
source has an explicit mapping to our classes. Unmapped classes are dropped.

Roboflow allows a young workspace only 20 exports of other people's datasets a week, so downloads are cached
(point raw_dir at Google Drive) and several API keys can be given: the next one is used when one hits the limit.

Used by training/models_colab.ipynb; also runs locally:
  ROBOFLOW_API_KEY=... python training/footpath_data.py --group currency --out /tmp/currency
"""
import argparse
import os
import random
import re
import shutil
import time
import zipfile
from pathlib import Path

import requests
import yaml

# Order matters: new classes are only ever appended, the backend reads these names (core/walk.py).
FOOTPATH_CLASSES = ["tactile_guide", "tactile_warning", "curb", "stairs", "pothole", "open_drain",
                    "speed_bump", "bollard", "crosswalk", "railing", "wall", "tree", "branch", "obstacle"]

# Anything that blocks the way and has no class of its own. Spoken as "Obstacle ahead".
_OBSTACLE = "obstacle"

# workspace/project/version -> {source class name -> our class}
FOOTPATH_SOURCES = {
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
    # Street obstacles for blind navigation: fences, trees, poles, barriers, bins, vendors, anything in the way
    "cath-oxqmx/obstacle-in-public-spaces/1": {
        "fence": "railing", "tree": "tree", "pole": "bollard", "pothole": "pothole", "stair": "stairs",
        "drain": "open_drain", "zebra cross": "crosswalk", "gate barrier": _OBSTACLE, "roadblock": _OBSTACLE,
        "obstacle": _OBSTACLE, "garbage bin": _OBSTACLE, "street vendor": _OBSTACLE, "plant pot": _OBSTACLE,
        "chair": _OBSTACLE},
    "ml-first/obstacle-detection-yeuzf-wyagl/2": {
        "tree": "tree", "electric pole": "bollard", "uncovered manhole": "open_drain"},
    "addis-ababa-university-1vjjp/obstacle-detection-amluh/20": {
        "pole": "bollard", "pathwaylight": "bollard", "tree": "tree", "fence": "railing", "trash can": _OBSTACLE,
        "bollard": "bollard", "stone": _OBSTACLE, "hole": "pothole", "road divider": _OBSTACLE,
        "obstacle": _OBSTACLE},
    "myspace-ylowk/final-shbjt/1": {"long pole": "bollard", "wall": "wall", "tree": "tree", "pole": "bollard"},
    "my-workspace-jbnon/railing/4": {"railing": "railing"},
    "blind-people-t6hmw/obstacle-tdczq/1": {"obstacle": _OBSTACLE, "pothole": "pothole"},
}

# No public dataset labels overhanging branches, and railings/walls are missing from most of the sets above
# (an unlabelled railing teaches the model "railing = background"). An open-vocabulary model (YOLOE) labels
# these on every merged image; see autolabel(). Prompt -> our class.
AUTOLABEL = {
    "tree branch": "branch", "low hanging branch": "branch",
    "railing": "railing", "metal fence": "railing", "handrail": "railing",
    "wall": "wall",
}

PATH_CLASSES = ["walkable", "road"]
PATH_SOURCES = {
    "sidewalk/sidewalk-segmentation/4": {"sidewalk": "walkable", "path": "walkable", "roadway": "road"},
    "sidewalk/sidewalkyolos/1": {"sidewalk": "walkable", "roadway": "road"},
    "tanwa-workspace/sidewalk-segmentation-wj5dv/4": {"walkable path": "walkable", "road": "road"},
    "80/walkable_seg/3": {"walkable": "walkable"},
}

CURRENCY_CLASSES = ["10", "20", "50", "100", "200", "500", "2000"]


def _notes(*pairs):
    return {k: v for keys, v in pairs for k in keys}


CURRENCY_SOURCES = {
    "omkar-patkar-fes59/indian-currency-notes/4": {c: c for c in CURRENCY_CLASSES},
    "currency/indian_currency-soosh/8": {f"n{c}": c for c in CURRENCY_CLASSES},
    "iit-pallakkad/detect-indian-currency/2": {f"{c}rupee note": c for c in CURRENCY_CLASSES},
    "currency-xur53/indian_currency_detection-vpubr/3": {
        **{c: c for c in CURRENCY_CLASSES}, "ten": "10", "twenty": "20", "fifty": "50", "hundred": "100"},
    "abdul-rasheed-wxd6v/combined-currency-detection/1": _notes(
        (("india10old", "india10new", "india10old gandhi", "india10new gandhi"), "10"),
        (("india20", "india20 gandhi"), "20"),
        (("india50old", "india50new", "india50old gandhi", "india50new gandhi"), "50"),
        (("india100old", "india100new", "india100old gandhi", "india100new gandhi"), "100"),
        (("india200", "india200 gandhi"), "200"),
        (("india500", "india500 gandhi"), "500"),
        (("india2000", "india2000 gandhi"), "2000")),
    "pesuio/indian-currency-notes-uezrx/3": {f"{c}rs": c for c in CURRENCY_CLASSES},
    "jay-kumar-ydmrn/indian-currency-detector-boyiq/1": _notes(
        (("ten front", "ten back"), "10"), (("twenty front", "twenty back"), "20"),
        (("fifty front", "fifty back"), "50"), (("hundred front", "hundred back"), "100"),
        (("two hundred front", "two hundred back", "two hundread front"), "200"),
        (("five hundred front", "five hundred back", "500"), "500"),
        (("two thousand front", "two thousand back"), "2000")),
}

GROUPS = {
    "footpath": {"classes": FOOTPATH_CLASSES, "sources": FOOTPATH_SOURCES, "segment": False, "cap": 2000},
    "path": {"classes": PATH_CLASSES, "sources": PATH_SOURCES, "segment": True, "cap": 3000},
    "currency": {"classes": CURRENCY_CLASSES, "sources": CURRENCY_SOURCES, "segment": False, "cap": 3000},
}

NEGATIVE_SHARE = 0.1   # images left with no labels after mapping, kept as background
IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


class ExportLimit(Exception):
    pass


def norm(name):
    """'Open Manhole(not overflowing)', 'open-manhole-not overflowing-' -> 'open manhole not overflowing'."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", str(name).lower()).split())


def download(spec, key, dest):
    """Roboflow export in YOLOv8 format, unzipped into dest. Skips when already there."""
    if (dest / "data.yaml").exists():
        return dest
    ws, project, version = spec.split("/")
    for attempt in range(8):
        r = requests.get(f"https://api.roboflow.com/{ws}/{project}/{version}/yolov8", params={"api_key": key}, timeout=120)
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        err = body.get("error") or {}
        if "limit" in str(err.get("code", "")):
            raise ExportLimit(err.get("message", "export limit"))
        if r.status_code == 429 or (r.ok and "export" not in body):  # export still being generated
            time.sleep(15 * (attempt + 1))
            continue
        r.raise_for_status()
        break
    else:
        raise RuntimeError("export not ready, try again later")
    link = body["export"]["link"]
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


def _remap(label_path, names, mapping, classes, segment):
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
            if segment:
                if len(coords) < 6:  # a plain box in a segmentation set: no outline to learn from
                    continue
            elif len(coords) > 4:  # polygon -> bounding box
                xs, ys = [float(v) for v in coords[0::2]], [float(v) for v in coords[1::2]]
                x1, x2, y1, y2 = min(xs), max(xs), min(ys), max(ys)
                coords = [f"{(x1 + x2) / 2:.6f}", f"{(y1 + y2) / 2:.6f}", f"{x2 - x1:.6f}", f"{y2 - y1:.6f}"]
            lines.append(" ".join([str(classes.index(dst))] + coords))
    return lines


def merge(raw_dir, out_dir, group, seed=0):
    g = GROUPS[group]
    classes, sources, segment, cap = g["classes"], g["sources"], g["segment"], g["cap"]
    rng = random.Random(seed)
    out_dir = Path(out_dir)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    for split in ("train", "valid"):
        (out_dir / split / "images").mkdir(parents=True, exist_ok=True)
        (out_dir / split / "labels").mkdir(parents=True, exist_ok=True)
    counts = {c: 0 for c in classes}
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
        for split, pairs, limit in (("train", train, cap), ("valid", valid, cap // 5)):
            for img, lab in pairs:
                if kept[split] >= limit:
                    break
                lines = _remap(lab, names, mapping, classes, segment)
                if not lines and rng.random() > NEGATIVE_SHARE:
                    continue
                stem = f"s{i:02d}_{img.stem}"[:150]
                shutil.copy(img, out_dir / split / "images" / (stem + img.suffix.lower()))
                (out_dir / split / "labels" / (stem + ".txt")).write_text("\n".join(lines) + ("\n" if lines else ""))
                if split == "train":
                    for line in lines:
                        counts[classes[int(line.split()[0])]] += 1
                kept[split] += 1
        unmapped = sorted({norm(n) for n in names} - set(mapping))
        report.append(f"{spec}: {kept['train']} train / {kept['valid']} valid images; dropped classes {unmapped}")
    data = out_dir / "data.yaml"
    data.write_text(yaml.safe_dump({"path": str(out_dir.resolve()), "train": "train/images", "val": "valid/images",
                                    "names": dict(enumerate(classes))}, sort_keys=False))
    return data, counts, report


def fetch(keys, group, raw_dir):
    """Download every source of a group that is not cached yet. Returns the specs still missing."""
    keys = [k for k in (keys if isinstance(keys, (list, tuple)) else [keys]) if k]
    missing = []
    for spec in GROUPS[group]["sources"]:
        dest = Path(raw_dir) / spec.replace("/", "__")
        while True:
            if not keys:
                missing.append(spec)
                break
            try:
                download(spec, keys[0], dest)
                print("ok", spec)
                break
            except ExportLimit as exc:
                print(f"key ...{keys[0][-4:]} hit the weekly export limit ({exc}); trying the next key")
                keys = keys[1:]
            except Exception as exc:  # one dataset going private should not stop the rest
                print("FAILED", spec, exc)
                missing.append(spec)
                break
    return missing


def build(keys, group, raw_dir, out_dir):
    missing = fetch(keys, group, raw_dir)
    if missing:
        print(f"\n{len(missing)} datasets not downloaded: {missing}\n"
              "Add another Roboflow key (ROBOFLOW_API_KEY_2 secret) or run again next week; "
              "what is already downloaded stays cached.")
    data, counts, report = merge(raw_dir, out_dir, group)
    print("\n".join(report))
    print("training labels per class:", counts)
    return data


def autolabel(data_yaml, prompts=AUTOLABEL, conf=0.3, weights="yoloe-11l-seg.pt", batch=32):
    """Adds boxes for branches / railings / walls with an open-vocabulary model, where none of that class exists.

    Only for the footpath group. Run on a GPU (Colab): ~10 min for 30k images.
    """
    from ultralytics import YOLOE
    cfg = yaml.safe_load(Path(data_yaml).read_text())
    classes = list(cfg["names"].values())
    root = Path(cfg["path"])
    texts = list(prompts)
    model = YOLOE(weights)
    model.set_classes(texts, model.get_text_pe(texts))
    added = {c: 0 for c in set(prompts.values())}
    images = [p for split in ("train", "valid") for p in sorted((root / split / "images").iterdir())]
    for i in range(0, len(images), batch):
        chunk = images[i:i + batch]
        for img, res in zip(chunk, model.predict([str(p) for p in chunk], conf=conf, imgsz=640, verbose=False)):
            lab = img.parent.parent / "labels" / (img.stem + ".txt")
            lines = lab.read_text().splitlines() if lab.exists() else []
            have = {classes[int(line.split()[0])] for line in lines if line.strip()}
            new = []
            for (cx, cy, w, h), cls in zip(res.boxes.xywhn.tolist(), res.boxes.cls.tolist()):
                ours = prompts[texts[int(cls)]]
                if ours in have or w * h > 0.8:  # already labelled by a human, or the whole frame
                    continue
                new.append(f"{classes.index(ours)} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}")
                added[ours] += 1
            if new:
                lab.write_text("\n".join(lines + new) + "\n")
        if i % (batch * 50) == 0:
            print(f"{i}/{len(images)} images, added {added}")
    print("auto-labelled boxes:", added)
    return added


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--group", choices=GROUPS, default="footpath")
    p.add_argument("--raw", default="/tmp/roboflow_raw")
    p.add_argument("--out", default=None)
    a = p.parse_args()
    keys = [os.environ.get("ROBOFLOW_API_KEY"), os.environ.get("ROBOFLOW_API_KEY_2")]
    build(keys, a.group, a.raw, a.out or f"/tmp/{a.group}")
