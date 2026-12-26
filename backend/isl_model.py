"""Compact temporal CNN for isolated ISL signs from normalized landmarks."""
from functools import lru_cache
from pathlib import Path
import json
import os
import numpy as np
from .reference_model import describe, mirror

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "models" / "isl_cnn.onnx"
VOCAB = ROOT / "models" / "isl_vocabulary.json"
FUSION_MODEL = ROOT / "models" / "isl_spatial_gru.onnx"
FUSION_CONFIG = ROOT / "models" / "isl_fusion.json"


def encode(points, mask):
    points = np.clip(points.reshape(32, 102), -8, 8)
    return np.concatenate((points, mask.astype(np.float32)), axis=1).T.copy()


def available():
    return MODEL.is_file() and VOCAB.is_file()


@lru_cache(maxsize=1)
def vocabulary():
    return json.loads(VOCAB.read_text(encoding="utf-8")) if VOCAB.is_file() else {"labels": []}


@lru_cache(maxsize=1)
def session():
    import onnxruntime as ort
    if os.environ.get("SIGNBRIDGE_CPU_ONLY") == "1":
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        return ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])
    from .cuda_runtime import prepare_cuda
    try:
        prepare_cuda()
        ort.preload_dlls()
        if "CUDAExecutionProvider" in ort.get_available_providers():
            candidate = ort.InferenceSession(str(MODEL), providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
            if "CUDAExecutionProvider" in candidate.get_providers():
                return candidate
    except Exception as exc:
        print("ISL CUDA initialization failed, using CPU:", exc)
    return ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])


@lru_cache(maxsize=1)
def fusion_config():
    if FUSION_MODEL.is_file() and FUSION_CONFIG.is_file():
        return json.loads(FUSION_CONFIG.read_text(encoding="utf-8"))
    return None


@lru_cache(maxsize=1)
def fusion_session():
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if "CUDAExecutionProvider" in session().get_providers() else ["CPUExecutionProvider"]
    return ort.InferenceSession(str(FUSION_MODEL), options, providers=providers)


def infer_logits(inputs):
    logits = session().run(None, {"landmarks": inputs})[0]
    config = fusion_config()
    if config and config["weight"] > 0:
        weight = config["weight"]
        extra = fusion_session().run(None, {"landmarks": inputs})[0]
        logits = (1 - weight) * logits + weight * extra
    return logits


def classify(seq):
    points, mask = describe(seq)
    inputs = np.stack([encode(points, mask), encode(*mirror(points, mask))])
    runtime = session()
    logits = infer_logits(inputs)
    logits = logits.mean(axis=0)
    probabilities = np.exp(logits - logits.max())
    probabilities /= probabilities.sum()
    vocab = vocabulary()
    indices = np.argsort(probabilities)[-3:][::-1]
    suggestions = [{"label": vocab["labels"][int(i)], "score": round(float(probabilities[i]), 3)} for i in indices]
    score = float(probabilities[indices[0]])
    accepted = score >= vocab["threshold"] and score >= 1.5 * float(probabilities[indices[1]])
    rejection_reason = None
    if not accepted:
        rejection_reason = "low_confidence"
    if accepted:
        from .rejection import check
        accepted = check(inputs, int(indices[0]))
        if not accepted:
            rejection_reason = "non_sign_or_out_of_distribution"
    config = fusion_config()
    source = "ISL CNN + GRU fusion" if config and config["weight"] > 0 else "ISL temporal CNN"
    return {"label": suggestions[0]["label"] if accepted else None,
            "source": source, "score": round(score, 3), "suggestions": suggestions,
            "accepted": bool(accepted), "rejection_reason": rejection_reason,
            "threshold": vocab["threshold"],
            "engine": "CUDA" if "CUDAExecutionProvider" in runtime.get_providers() else "CPU"}
