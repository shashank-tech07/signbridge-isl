"""Compare a prediction with nearby training examples before accepting it."""
from functools import lru_cache
from pathlib import Path
import json
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
REFS = ROOT / "models" / "isl_rejection.npz"
CONFIG = ROOT / "models" / "isl_rejection.json"
BACKGROUND = ROOT / "data" / "background"


def unpack(encoded):
    return encoded[:102].T.reshape(32, 51, 2)[::4].astype(np.float32), encoded[-2:].T[::4] > .5


def motion(encoded):
    p, m = unpack(encoded)
    active = m[1:] & m[:-1]
    changes = np.linalg.norm(p[1:, 9:].reshape(7, 2, 21, 2) - p[:-1, 9:].reshape(7, 2, 21, 2), axis=-1).mean(axis=-1)
    return float(changes[active].mean()) if active.any() else 0.0


def distances(encoded, points, masks):
    q, qm = unpack(encoded)
    body = ((points[:, :, :9] - q[None, :, :9]) ** 2).mean(axis=(1, 2, 3)) * .2
    cost = body.copy()
    for side, start in enumerate((9, 30)):
        active = masks[:, :, side] & qm[None, :, side]
        mismatch = masks[:, :, side] ^ qm[None, :, side]
        p = points[:, :, start:start+21]; h = q[:, start:start+21]
        absolute = ((p - h[None]) ** 2).mean(axis=(2, 3))
        relative = (((p - p[:, :, :1]) - (h - h[:, :1])[None]) ** 2).mean(axis=(2, 3))
        cost += (active * (absolute + .5 * relative) + mismatch * .35).mean(axis=1)
    return cost


@lru_cache(maxsize=1)
def load():
    with np.load(REFS, allow_pickle=False) as data:
        points = data["points"].astype(np.float32)
        masks = data["masks"].astype(bool)
        labels = data["labels"].astype(int)
    return points, masks, labels, json.loads(CONFIG.read_text(encoding="utf-8"))


def measure(inputs, predicted, references):
    points, masks, labels = references[:3]
    d = np.minimum(distances(inputs[0], points, masks), distances(inputs[1], points, masks))
    same = labels == predicted
    nearest = float(d[same].min()) if same.any() else float("inf")
    other = float(d[~same].min()) if (~same).any() else float("inf")
    return nearest, other, motion(inputs[0])


def accepts(values, config):
    nearest, other, movement = values
    return (nearest <= config["max_distance"] and nearest <= other * config["ratio"]
            and movement >= config["min_motion"])


def check(inputs, predicted):
    if not REFS.is_file() or not CONFIG.is_file():
        return False
    refs = load()
    values = measure(inputs, predicted, refs)
    if not accepts(values, refs[3]):
        return False
    points, masks = [], []
    for path in BACKGROUND.glob("*.npz"):
        with np.load(path, allow_pickle=False) as data:
            p, m = unpack(data["encoded"])
            points.append(p); masks.append(m)
    if points:
        points, masks = np.stack(points), np.stack(masks)
        distance = min(float(distances(q, points, masks).min()) for q in inputs)
        if distance <= .6 and distance <= values[0] * 1.15:
            return False
    return True
