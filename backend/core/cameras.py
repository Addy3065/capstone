import io

import requests

SNAPSHOT_HINTS = {
    "esp32": "/capture",
    "ipwebcam": "/shot.jpg",
    "droidcam": "/cam/1/frame.jpg",
}


class CameraError(Exception):
    pass


def snapshot_url(camera):
    url = camera.url.rstrip("/")
    hint = SNAPSHOT_HINTS.get(camera.kind)
    if hint and url.count("/") <= 2:
        url += hint
    return url


def fetch_snapshot(camera, timeout=6):
    url = snapshot_url(camera)
    try:
        r = requests.get(url, timeout=timeout, stream=True)
        r.raise_for_status()
        ctype = r.headers.get("Content-Type", "")
        if "multipart" in ctype:
            data = b""
            for chunk in r.iter_content(4096):
                data += chunk
                start = data.find(b"\xff\xd8")
                end = data.find(b"\xff\xd9", start + 2)
                if start != -1 and end != -1:
                    data = data[start:end + 2]
                    break
                if len(data) > 5_000_000:
                    raise CameraError("No JPEG frame in stream")
        else:
            data = r.content
        r.close()
    except requests.RequestException as exc:
        raise CameraError(f"Camera not reachable at {url}: {exc.__class__.__name__}") from exc
    if not data.startswith(b"\xff\xd8"):
        raise CameraError(f"{url} did not return a JPEG image")
    buf = io.BytesIO(data)
    buf.name = "camera.jpg"
    return buf
