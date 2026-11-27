"""Train the tactile paving ("braille block") detector used by live walking guidance.

The trained weights go to backend/models/tactile.pt; the server picks them up on its next start
and stops using the built-in colour + texture detector.

Dataset: any YOLO-format detection dataset (a folder with data.yaml). Class names containing
"warn", "dot", "stop" or "attention" are treated as warning blocks; every other class as guide blocks.

  # a dataset you already downloaded
  .venv/bin/python training/train_tactile.py --data /path/to/dataset/data.yaml

  # or straight from Roboflow Universe (free account, key in .env as ROBOFLOW_API_KEY)
  .venv/bin/python training/train_tactile.py --roboflow WORKSPACE/PROJECT/VERSION

Run from backend/. On this 2-core server, 30 epochs on ~1,000 images takes a few hours.
"""
import argparse
import os
import shutil
import sys
import zipfile
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent


def roboflow(spec, dest):
    key = os.environ.get("ROBOFLOW_API_KEY")
    if not key:
        sys.exit("Set ROBOFLOW_API_KEY in .env (free at roboflow.com → Settings → API keys).")
    ws, project, version = spec.split("/")
    meta = requests.get(f"https://api.roboflow.com/{ws}/{project}/{version}/yolov8", params={"api_key": key}, timeout=60)
    meta.raise_for_status()
    link = meta.json()["export"]["link"]
    dest.mkdir(parents=True, exist_ok=True)
    archive = dest / "data.zip"
    with requests.get(link, stream=True, timeout=600) as r:
        r.raise_for_status()
        with open(archive, "wb") as f:
            shutil.copyfileobj(r.raw, f)
    zipfile.ZipFile(archive).extractall(dest)
    archive.unlink()
    return dest / "data.yaml"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--data")
    p.add_argument("--roboflow")
    p.add_argument("--epochs", type=int, default=30)
    p.add_argument("--imgsz", type=int, default=416)
    args = p.parse_args()
    if not args.data and not args.roboflow:
        p.error("give --data or --roboflow")
    data = Path(args.data) if args.data else roboflow(args.roboflow, ROOT / "training" / "data")

    from ultralytics import YOLO
    model = YOLO(str(ROOT / "yolo26n.pt"))
    model.train(data=str(data), epochs=args.epochs, imgsz=args.imgsz, batch=8, workers=2, device="cpu",
                project=str(ROOT / "training" / "runs"), name="tactile", exist_ok=True, patience=10)
    best = ROOT / "training" / "runs" / "tactile" / "weights" / "best.pt"
    (ROOT / "models").mkdir(exist_ok=True)
    shutil.copy(best, ROOT / "models" / "tactile.pt")
    print("Saved", ROOT / "models" / "tactile.pt", "- restart the server to use it.")


if __name__ == "__main__":
    main()
