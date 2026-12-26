from pathlib import Path
from typing import Literal
import json
import os
import time
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from .recognizer import (model_status, predict, save_sample, sample_labels, find_recording,
                         save_background, save_alphabet, train_alphabet)

ROOT = Path(__file__).resolve().parents[1]
app = FastAPI(title="SignBridge ISL Platform", version="2.0.0")
MAX_BYTES = 16 * 1024 * 1024
HOSTED_READ_ONLY = os.environ.get("SIGNBRIDGE_READ_ONLY") == "1"

# Allow configurable CORS origins for separate frontend/backend deployments.
cors_origins = [o.strip() for o in os.environ.get("SIGNBRIDGE_CORS_ORIGINS", "*").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


async def read_video(request):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_BYTES:
            raise HTTPException(413, "Video exceeds 16 MB.")
    if not data:
        raise HTTPException(400, "Video is empty.")
    return bytes(data)


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "signbridge-isl"}


@app.get("/api/status")
def status():
    data = model_status()
    data["read_only"] = HOSTED_READ_ONLY
    return data


@app.get("/api/metrics")
def metrics():
    models_dir = ROOT / "models"
    result = {}
    for key, filename in (
        ("vocabulary", "isl_vocabulary.json"),
        ("fusion", "isl_fusion.json"),
        ("rejection", "isl_rejection.json"),
    ):
        path = models_dir / filename
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            if key == "vocabulary":
                result["isl_classes"] = len(raw.get("labels", []))
                result["threshold"] = raw.get("threshold")
                result["cnn"] = raw.get("metrics", {})
            else:
                result[key] = raw
    return result


@app.get("/api/samples")
def samples():
    return sample_labels()


@app.get("/api/vocabulary")
def vocabulary():
    from . import isl_model
    return isl_model.vocabulary() if isl_model.available() else {"labels": []}


@app.post("/api/predict")
async def recognize(request: Request, mode: Literal["include", "greetings", "isl", "alphabet"] = "isl"):
    video = await read_video(request)
    started = time.perf_counter()
    try:
        result = await run_in_threadpool(predict, video, mode)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(500, f"Prediction failed: {exc}") from exc
    result["latency_ms"] = round((time.perf_counter() - started) * 1000)
    return result


@app.post("/api/samples")
async def add_sample(request: Request, label: str, keep_video: bool = False):
    if HOSTED_READ_ONLY:
        raise HTTPException(403, "Personal training is disabled in read-only hosted mode.")
    video = await read_video(request)
    try:
        return await run_in_threadpool(save_sample, video, label, keep_video)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/background")
async def add_background(request: Request):
    if HOSTED_READ_ONLY:
        raise HTTPException(403, "Background sample saving is disabled in read-only hosted mode.")
    video = await read_video(request)
    try:
        return await run_in_threadpool(save_background, video)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/alphabet/samples")
async def alphabet_sample(request: Request, letter: str):
    if HOSTED_READ_ONLY:
        raise HTTPException(403, "Personal alphabet training is disabled in read-only hosted mode.")
    video = await read_video(request)
    try:
        return await run_in_threadpool(save_alphabet, video, letter)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/alphabet/train")
async def alphabet_train():
    if HOSTED_READ_ONLY:
        raise HTTPException(403, "Personal alphabet training is disabled in read-only hosted mode.")
    try:
        return await run_in_threadpool(train_alphabet)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/sign-video")
def sign_video(label: str):
    path = find_recording(label)
    if path is None:
        raise HTTPException(404, "No replay recording for this label.")
    return FileResponse(path, media_type="video/webm")


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="website")
