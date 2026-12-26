"""Train a personal ISL fingerspelling classifier from labeled clips."""
from collections import Counter
from functools import lru_cache
from pathlib import Path
import json
import uuid
import numpy as np
from .reference_model import describe, mirror
from .isl_model import encode
from .rejection import unpack, distances

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "data" / "alphabet_samples"
MODEL_DIR = ROOT / "data" / "alphabet_model"


def counts():
    return dict(Counter(p.name.split("_", 1)[0] for p in SAMPLES.glob("*.npz")))


def available():
    return all((MODEL_DIR / name).is_file() for name in ("alphabet.onnx", "alphabet.json", "references.npz"))


def save(seq, letter):
    letter = letter.strip().upper()
    if len(letter) != 1 or letter not in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        raise ValueError("Choose a letter from A to Z.")
    p, m = describe(seq)
    SAMPLES.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(SAMPLES / (letter + "_" + uuid.uuid4().hex + ".npz"),
                        x=encode(p, m), mirror=encode(*mirror(p, m)))
    return {"counts": counts()}


def train():
    import torch
    from torch import nn
    from .spatial_network import SpatialGRU
    tally = counts()
    letters = sorted(k for k, n in tally.items() if n >= 3)
    if len(letters) < 2:
        raise ValueError("Record at least 3 clips each for at least 2 letters.")
    torch.set_num_threads(4); torch.manual_seed(42)
    train_x, train_m, train_y, val_x, val_m, val_y = [], [], [], [], [], []
    for index, letter in enumerate(letters):
        files = sorted(SAMPLES.glob(letter + "_*.npz"))
        for n, path in enumerate(files):
            with np.load(path, allow_pickle=False) as f:
                x, m = f["x"], f["mirror"]
            if n == len(files)-1:
                val_x.append(x); val_m.append(m); val_y.append(index)
            else:
                train_x.append(x); train_m.append(m); train_y.append(index)
    x, m, y = np.stack(train_x), np.stack(train_m), np.array(train_y, dtype=np.int64)
    vx, vm, vy = np.stack(val_x), np.stack(val_m), np.array(val_y)
    model = SpatialGRU(len(letters))
    optimizer = torch.optim.AdamW(model.parameters(), lr=.001)
    loss = nn.CrossEntropyLoss(label_smoothing=.03)
    a, b, target = torch.from_numpy(x), torch.from_numpy(m), torch.from_numpy(y)
    best, state = -1., None
    for _ in range(80):
        model.train()
        for ids in torch.randperm(len(a)).split(32):
            batch = torch.where(torch.rand(len(ids), 1, 1) < .5, a[ids], b[ids])
            batch[:, :102] += torch.randn_like(batch[:, :102]) * .015
            optimizer.zero_grad(); error = loss(model(batch), target[ids]); error.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 2.); optimizer.step()
        model.eval()
        with torch.no_grad():
            logits = (model(torch.from_numpy(vx)) + model(torch.from_numpy(vm))) / 2
            score = float((logits.argmax(1).numpy() == vy).mean())
            # Validation loss breaks ties on small validation sets.
            quality = score - .001 * float(loss(logits, torch.from_numpy(vy.astype(np.int64))))
        if quality > best:
            best, state = quality, {k: v.clone() for k, v in model.state_dict().items()}
    model.load_state_dict(state); model.eval()
    with torch.no_grad():
        logits = (model(torch.from_numpy(vx)) + model(torch.from_numpy(vm))) / 2
        accuracy = float((logits.argmax(1).numpy() == vy).mean())
    points, masks = zip(*(unpack(item) for item in x))
    # Use validation clips to set an approximate same-letter distance limit.
    distances_val = []
    for q, qm, label in zip(vx, vm, vy):
        d = np.minimum(distances(q, np.stack(points), np.stack(masks)), distances(qm, np.stack(points), np.stack(masks)))
        distances_val.append(float(d[y == label].min()))
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(model, torch.zeros(2, 104, 32), str(MODEL_DIR / "alphabet.onnx"),
                      input_names=["landmarks"], output_names=["logits"], opset_version=17,
                      dynamic_axes={"landmarks": {0: "batch"}, "logits": {0: "batch"}}, dynamo=False)
    np.savez_compressed(MODEL_DIR / "references.npz", points=np.stack(points).astype(np.float16),
                        masks=np.stack(masks), labels=y)
    config = {"letters": letters, "validation_accuracy": round(accuracy, 3),
              "max_distance": max(.1, float(np.quantile(distances_val, .9)) * 1.25)}
    (MODEL_DIR / "alphabet.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    load_model.cache_clear()
    return config


@lru_cache(maxsize=1)
def load_model():
    import onnxruntime as ort
    options = ort.SessionOptions(); options.intra_op_num_threads = 2
    runtime = ort.InferenceSession(str(MODEL_DIR / "alphabet.onnx"), options, providers=["CPUExecutionProvider"])
    config = json.loads((MODEL_DIR / "alphabet.json").read_text(encoding="utf-8"))
    with np.load(MODEL_DIR / "references.npz", allow_pickle=False) as f:
        refs = (f["points"].astype(np.float32), f["masks"], f["labels"])
    return runtime, config, refs


def classify(seq):
    if not available():
        raise ValueError("Train your personal alphabet in Sign builder first.")
    p, m = describe(seq)
    inputs = np.stack([encode(p, m), encode(*mirror(p, m))])
    runtime, config, refs = load_model()
    logits = runtime.run(None, {"landmarks": inputs})[0].mean(axis=0)
    prob = np.exp(logits - logits.max()); prob /= prob.sum()
    order = np.argsort(prob)[::-1]; top = int(order[0])
    d = np.minimum(distances(inputs[0], refs[0], refs[1]), distances(inputs[1], refs[0], refs[1]))
    same = refs[2] == top
    near = float(d[same].min()); other = float(d[~same].min())
    accepted = prob[top] >= .75 and near <= config["max_distance"] and near <= other
    return {"label": config["letters"][top] if accepted else None, "source": "Personal alphabet CNN + GRU",
            "score": round(float(prob[top]), 3),
            "suggestions": [{"label": config["letters"][i], "score": round(float(prob[i]), 3)} for i in order[:3]]}
