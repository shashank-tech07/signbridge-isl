from pathlib import Path
import json
import uuid
import threading

import numpy as np
from .features import extract, include_input, template_input

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = ROOT / "models" / "include50_lstm_weights.pt"
LABELS = ROOT / "models" / "include50_labels.json"
SAMPLES = ROOT / "data" / "samples"
_model = None
_device = None
_session = None
_ort_checked = False
_lock = threading.Lock()
DISPLAY = {
    "biglarge": "Big / large", "goodmorning": "Good morning",
    "smalllittle": "Small / little", "storeorshop": "Store / shop",
    "thankyou": "Thank you", "trainticket": "Train ticket",
    "tshirt": "T-shirt", "youplural": "You (plural)",
}


def model_status():
    from . import isl_model, alphabet
    from .rejection import BACKGROUND
    vocab = isl_model.vocabulary() if isl_model.available() else {"labels": []}
    fusion = isl_model.fusion_config() if isl_model.available() else None
    return {"pretrained_available": WEIGHTS.is_file() and LABELS.is_file(),
            "isl_available": isl_model.available(),
            "isl_classes": len(vocab.get("labels", [])),
            "isl_fusion_active": bool(fusion and fusion.get("weight", 0) > 0),
            "isl_threshold": vocab.get("threshold"),
            "alphabet_available": alphabet.available(),
            "alphabet_counts": alphabet.counts(),
            "background_samples": len(list(BACKGROUND.glob("*.npz"))) if BACKGROUND.is_dir() else 0,
            "custom_samples": len(list(SAMPLES.glob("*.npz")))}


def load_model():
    global _model, _device
    import torch
    if _model is not None:
        return _model

    # Same parameter names and dimensions as INCLUDE's LSTM.
    class IncludeLSTM(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.lstm = torch.nn.LSTM(134, 256, num_layers=5, batch_first=True,
                                      bidirectional=True, dropout=0.2)
            self.l1 = torch.nn.Linear(512, 50)

        def forward(self, x):
            x, _ = self.lstm(x)
            return self.l1(x.max(dim=1).values)

    _device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    weights = torch.load(WEIGHTS, map_location="cpu", weights_only=True)
    model = IncludeLSTM()
    model.load_state_dict(weights)
    _model = model.to(_device).eval()
    return _model


def infer_scores(sequence):
    """Use the optional ONNX CUDA provider when available, with a Torch fallback."""
    global _session, _ort_checked
    onnx_file = ROOT / "models" / "include50_lstm.onnx"
    if not _ort_checked:
        _ort_checked = True
        if onnx_file.is_file():
            try:
                import onnxruntime as ort
                from .cuda_runtime import prepare_cuda
                prepare_cuda()
                ort.preload_dlls()
                if "CUDAExecutionProvider" in ort.get_available_providers():
                    session = ort.InferenceSession(str(onnx_file), providers=[
                        "CUDAExecutionProvider", "CPUExecutionProvider"])
                    if "CUDAExecutionProvider" in session.get_providers():
                        _session = session
            except Exception as exc:
                print("CUDA ONNX initialization failed, using Torch:", exc)
    if _session is not None:
        logits = _session.run(None, {"landmarks": sequence[None].astype(np.float32)})[0][0]
        logits = logits - logits.max()
        exp = np.exp(logits)
        return exp / exp.sum()
    import torch
    model = load_model()
    with torch.inference_mode():
        x = torch.from_numpy(sequence).unsqueeze(0).to(_device)
        return model(x).softmax(dim=-1)[0].cpu().numpy()


def save_sample(video, label, keep_video=False):
    label = label.strip()
    if not label or len(label) > 60:
        raise ValueError("Enter a label of 1 to 60 characters.")
    with _lock:
        seq = extract(video)
        features = template_input(seq)
        SAMPLES.mkdir(parents=True, exist_ok=True)
        sample_id = uuid.uuid4().hex
        np.savez_compressed(SAMPLES / (sample_id + ".npz"),
                            features=features, label=np.array(label))
        if keep_video:
            (SAMPLES / (sample_id + ".webm")).write_bytes(video)
    return {"label": label, "samples": model_status()["custom_samples"]}


def save_background(video):
    from .isl_features import extract_holistic
    from .reference_model import describe
    from .isl_model import encode
    from .rejection import BACKGROUND
    with _lock:
        points, mask = describe(extract_holistic(video))
        BACKGROUND.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(BACKGROUND / (uuid.uuid4().hex + ".npz"), encoded=encode(points, mask))
    return {"background_samples": len(list(BACKGROUND.glob("*.npz")))}


def save_alphabet(video, letter):
    from . import alphabet
    from .isl_features import extract_holistic
    with _lock:
        return alphabet.save(extract_holistic(video), letter)


def train_alphabet():
    from . import alphabet
    with _lock:
        return alphabet.train()


def find_recording(label):
    """Find a user-approved recording by its stored sign label."""
    for path in sorted(SAMPLES.glob("*.npz")):
        video = path.with_suffix(".webm")
        if video.is_file():
            with np.load(path, allow_pickle=False) as sample:
                if str(sample["label"].item()).casefold() == label.strip().casefold():
                    return video
    return None


def sample_labels():
    counts = {}
    for path in SAMPLES.glob("*.npz"):
        with np.load(path, allow_pickle=False) as sample:
            label = str(sample["label"].item())
            counts[label] = counts.get(label, 0) + 1
    return counts


def predict(video, mode="include"):
    with _lock:
        if mode in ("isl", "alphabet"):
            from .isl_features import extract_holistic
            seq = extract_holistic(video)
        else:
            seq = extract(video)
        if mode == "alphabet":
            from .alphabet import classify
            return classify(seq)
        query = template_input(seq)
        matches = []
        for path in SAMPLES.glob("*.npz"):
            with np.load(path, allow_pickle=False) as sample:
                distance = float(np.sqrt(np.mean((query - sample["features"]) ** 2)))
                matches.append((distance, str(sample["label"].item())))
        matches.sort()
        if matches:
            distance, label = matches[0]
            competing = next((d for d, name in matches if name != label), None)
            if distance < 0.55 and (competing is None or distance < competing * 0.85):
                return {"label": label, "source": "personal examples",
                        "score": round(1 / (1 + distance), 3)}
        if mode == "greetings":
            from .reference_model import classify
            return classify(seq)
        if mode == "isl":
            from . import isl_model
            if not isl_model.available():
                raise ValueError("The ISL vocabulary model is not installed.")
            return isl_model.classify(seq)
        if model_status()["pretrained_available"]:
            labels = {index: name for name, index in json.loads(LABELS.read_text(encoding="utf-8")).items()}
            scores = infer_scores(include_input(seq))
            ranked = np.argsort(scores)[-3:][::-1]
            suggestions = []
            for index in ranked:
                raw = labels[int(index)]
                suggestions.append({"label": DISPLAY.get(raw, raw.capitalize()),
                                    "score": round(float(scores[index]), 3)})
            score = float(scores[ranked[0]])
            label = suggestions[0]["label"]
            return {"label": label if score >= 0.55 else None,
                    "source": "INCLUDE50", "score": round(score, 3),
                    "suggestions": suggestions,
                    "engine": "CUDA" if _session is not None else str(_device)}
        return {"label": None, "source": "personal examples", "score": None}
