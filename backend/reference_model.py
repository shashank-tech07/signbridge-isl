"""Sequence matching for a small, labeled ISL reference vocabulary."""
from pathlib import Path
from functools import lru_cache
import numpy as np
from .features import fill_missing

ROOT = Path(__file__).resolve().parents[1]
REFERENCES = ROOT / "models" / "greeting_references.npz"
BODY = [0, 2, 5, 11, 12, 13, 14, 15, 16]


def describe(seq):
    clean = fill_missing(seq)
    shoulders = clean[:, [11, 12]]
    valid = np.isfinite(seq[:, [11, 12]]).all(axis=(1, 2))
    if not valid.any():
        raise ValueError("Shoulders are needed for sequence matching.")
    center = shoulders[valid].mean(axis=(0, 1))
    scale = max(float(np.linalg.norm(shoulders[valid, 0] - shoulders[valid, 1], axis=1).mean()), 0.05)
    clean = (clean - center) / scale
    points = clean[:, BODY + list(range(25, 67))]
    mask = np.stack([np.isfinite(seq[:, a:a+21]).any(axis=(1, 2))
                     for a in (25, 46)], axis=1)
    times = np.linspace(0, len(seq)-1, 32)
    sampled = np.stack([np.interp(times, np.arange(len(seq)), points[:, j, c])
                        for j in range(points.shape[1]) for c in range(2)], axis=1)
    return sampled.reshape(32, 51, 2).astype(np.float32), mask[np.rint(times).astype(int)]


def mirror(points, mask):
    order = [0, 2, 1, 4, 3, 6, 5, 8, 7] + list(range(30, 51)) + list(range(9, 30))
    mirrored = points[:, order].copy()
    mirrored[:, :, 0] *= -1
    return mirrored, mask[:, ::-1].copy()


def distance(a, b):
    p, pm = a
    q, qm = b
    body = ((p[:, None, :9] - q[None, :, :9]) ** 2).mean(axis=(2, 3))
    cost = body * 0.2
    for side, start in enumerate((9, 30)):
        h1, h2 = p[:, start:start+21], q[:, start:start+21]
        active = pm[:, None, side] & qm[None, :, side]
        mismatch = pm[:, None, side] ^ qm[None, :, side]
        position = ((h1[:, None, 0] - h2[None, :, 0]) ** 2).mean(axis=2)
        shape = ((h1 - h1[:, :1])[:, None] - (h2 - h2[:, :1])[None, :]) ** 2
        cost += active * (position + 0.5 * shape.mean(axis=(2, 3))) + mismatch * 0.35
    n, m = cost.shape
    dp = np.full((n+1, m+1), np.inf)
    dp[0, 0] = 0
    for i in range(1, n+1):
        for j in range(max(1, i-6), min(m, i+6)+1):
            dp[i, j] = cost[i-1, j-1] + min(dp[i-1, j], dp[i, j-1], dp[i-1, j-1])
    return float(dp[n, m] / (n+m))


def best_distance(query, reference):
    return min(distance(query, reference), distance(mirror(*query), reference))


@lru_cache(maxsize=1)
def load_references():
    with np.load(REFERENCES, allow_pickle=False) as f:
        return [(str(label), (points.copy(), mask.copy()))
                for label, points, mask in zip(f["labels"], f["points"], f["masks"])]


def classify(seq):
    query = describe(seq)
    ranked = sorted((best_distance(query, reference), label)
                    for label, reference in load_references())
    by_label = {}
    for dist, label in ranked:
        by_label.setdefault(label, dist)
    candidates = sorted((dist, label) for label, dist in by_label.items())
    dist, label = candidates[0]
    runner_up = candidates[1][0] if len(candidates) > 1 else np.inf
    accepted = dist < 0.15 and dist < runner_up * 0.65
    return {"label": label if accepted else None, "source": "Greeting references",
            "score": round(1 / (1 + dist), 3),
            "suggestions": [{"label": name, "score": round(1 / (1 + d), 3)}
                            for d, name in candidates]}
