"""Walking routes and place search, proxied so the app needs no map SDK or API key.

Routes: OSRM foot profile on routing.openstreetmap.de (OpenStreetMap footpaths).
Search: Nominatim, biased to the user's position. Both are cached briefly.
"""
import math

import requests
from django.core.cache import cache

ROUTE_URL = "https://routing.openstreetmap.de/routed-foot/route/v1/foot/{a};{b}"
SEARCH_URL = "https://nominatim.openstreetmap.org/search"
HEADERS = {"User-Agent": "VisionAssist/1.0 (walking guidance for visually impaired users)"}


class RoutingError(Exception):
    pass


def _side(modifier):
    return {
        "left": "turn left", "right": "turn right",
        "slight left": "bear left", "slight right": "bear right",
        "sharp left": "turn sharp left", "sharp right": "turn sharp right",
        "uturn": "turn around", "straight": "continue straight",
    }.get(modifier or "", "continue")


def instruction(step):
    m = step["maneuver"]
    kind, mod, name = m.get("type"), m.get("modifier"), step.get("name") or ""
    on = f" onto {name}" if name else ""
    if kind == "depart":
        return f"Head {compass(m.get('bearing_after', 0))}{' on ' + name if name else ''}"
    if kind == "arrive":
        side = f" on your {mod}" if mod in ("left", "right") else ""
        return f"You have arrived{side}"
    if kind in ("roundabout", "rotary"):
        return f"At the roundabout, take exit {m.get('exit', 1)}{on}"
    if kind == "continue" or mod == "straight":
        return f"Continue straight{on}"
    return f"{_side(mod).capitalize()}{on}"


DIRS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]


def compass(deg):
    return DIRS[round((deg % 360) / 45) % 8]


def walking_route(a, b):
    """a, b = (lat, lng). Returns distance, duration, spoken steps and the path as [lat, lng] pairs."""
    key = "route:%.5f,%.5f:%.5f,%.5f" % (*a, *b)
    if (hit := cache.get(key)) is not None:
        return hit
    url = ROUTE_URL.format(a=f"{a[1]},{a[0]}", b=f"{b[1]},{b[0]}")
    try:
        r = requests.get(url, params={"steps": "true", "overview": "full", "geometries": "geojson"},
                         headers=HEADERS, timeout=12)
        data = r.json()
    except (requests.RequestException, ValueError) as exc:
        raise RoutingError("Route service is not reachable.") from exc
    if data.get("code") != "Ok" or not data.get("routes"):
        raise RoutingError("No walking route found to that place.")
    route = data["routes"][0]
    steps = []
    for leg in route["legs"]:
        for st in leg["steps"]:
            lng, lat = st["maneuver"]["location"]
            steps.append({
                "text": instruction(st),
                "type": st["maneuver"].get("type"),
                "modifier": st["maneuver"].get("modifier"),
                "name": st.get("name") or "",
                "lat": lat, "lng": lng,
                "distance_m": round(st["distance"], 1),  # length of the stretch after this maneuver
            })
    out = {
        "distance_m": round(route["distance"]),
        "duration_s": round(route["duration"]),
        "steps": steps,
        "path": [[lat, lng] for lng, lat in route["geometry"]["coordinates"]],
        "provider": "OpenStreetMap",
    }
    cache.set(key, out, 600)
    return out


def search_places(q, near=None, limit=5):
    key = "geo:%s:%s" % (q.lower(), "%.2f,%.2f" % near if near else "")
    if (hit := cache.get(key)) is not None:
        return hit
    params = {"q": q, "format": "jsonv2", "limit": limit, "addressdetails": 0}
    if near:
        d = 0.25  # ~25 km box around the user, preferred but not exclusive
        params["viewbox"] = f"{near[1] - d},{near[0] + d},{near[1] + d},{near[0] - d}"
    try:
        rows = requests.get(SEARCH_URL, params=params, headers=HEADERS, timeout=10).json()
    except (requests.RequestException, ValueError) as exc:
        raise RoutingError("Place search is not reachable.") from exc
    out = []
    for r in rows:
        lat, lng = float(r["lat"]), float(r["lon"])
        out.append({
            "name": r.get("name") or r["display_name"].split(",")[0],
            "address": r["display_name"],
            "latitude": lat, "longitude": lng,
            "distance_m": round(haversine(near, (lat, lng))) if near else None,
        })
    if near:
        out.sort(key=lambda p: p["distance_m"])
    cache.set(key, out, 3600)
    return out


def haversine(a, b):
    r = 6371000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))
