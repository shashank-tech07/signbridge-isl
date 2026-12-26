# SignBridge — Indian Sign Language (ISL) Translation Platform

A production-ready web platform for isolated Indian Sign Language recognition, powered by a **262-sign CNN + Spatial GRU fusion model** (`94.0%` held-out test accuracy), confidence & non-sign rejection filtering, live hand landmark visualization, practice studio, searchable dictionary, and personal alphabet trainer.

## Features

- **Real-time Webcam Recognition** with optional client-side MediaPipe hand landmark overlay (electric blue & teal skeleton), animated countdown ring, recording progress bar, and continuous capture mode.
- **262-Sign ISL CNN + GRU Fusion Model** (`isl_cnn.onnx` + `isl_spatial_gru.onnx`, kept strictly separate from `INCLUDE50`).
- **Confidence Filtering & Non-sign Rejection** using distance/motion thresholds (`isl_rejection.npz`) and user-flagged background clips.
- **Rich Output Panel** with animated confidence meter, top-3 ranked candidate bars, source/engine/latency telemetry, Text-to-Speech, auto-speak toggle, copy button, and local history with search & JSON export.
- **Video Upload Recognition** with drag-and-drop zone, inline preview, and WebM/MP4/MOV support (up to 16 MB).
- **Practice Studio** with official ISLRTC demonstrations (`Hello`, `Thank you`), step-by-step instructions, camera practice feedback, and 3-clip personal teaching.
- **Sign Builder & Personal ISL Alphabet Trainer (A–Z)** with visual clip progress grid and on-demand Spatial GRU training.
- **Searchable 262-Sign Dictionary** with category filtering and personal recording replay.
- **Mobile-First & Accessible** with front/rear camera switching, camera permission guide modal, collapsible navigation, high-contrast mode, and large text mode.

## Run Locally

Install 64-bit Python 3.11, then open a terminal in this folder:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install torch==2.5.1 --index-url https://download.pytorch.org/whl/cpu
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

On macOS/Linux, use `.venv/bin/python` instead of `.\.venv\Scripts\python.exe`.

Open **http://127.0.0.1:8000** in Chrome, Edge, or Safari and allow camera access.

## Deploy on Render (Docker)

This project includes a ready-to-deploy `Dockerfile`, `render.yaml`, `Procfile`, and `.python-version`:

1. Push this folder to a GitHub/GitLab repository.
2. In Render, click **New → Blueprint** (or **New → Web Service → Docker**) and select the repository.
3. Render automatically builds `Dockerfile` (with OpenCV/MediaPipe system libs and CPU PyTorch/ONNX Runtime), starts `uvicorn`, and verifies `/api/health`.
4. Optional environment variables (see `.env.example`):
   - `SIGNBRIDGE_CPU_ONLY=1` (default)
   - `SIGNBRIDGE_READ_ONLY=1` (recommended for public demos to disable personal training writes)
   - `SIGNBRIDGE_CORS_ORIGINS=*`

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/health` | Health check for Render / monitoring |
| `GET` | `/api/status` | Model availability, classes, fusion, and sample counts |
| `GET` | `/api/metrics` | Real CNN, GRU, fusion, and rejection benchmark metrics |
| `GET` | `/api/vocabulary` | Loaded 262-sign ISL vocabulary & threshold |
| `GET` | `/api/samples` | Saved personal sign example counts |
| `POST` | `/api/predict?mode=isl\|alphabet\|greetings\|include` | Recognize an uploaded/recorded video clip |
| `POST` | `/api/samples?label=...&keep_video=false` | Save a personal sign example |
| `POST` | `/api/background` | Save a non-sign clip for rejection filtering |
| `POST` | `/api/alphabet/samples?letter=A` | Save a personal alphabet clip |
| `POST` | `/api/alphabet/train` | Train personal Spatial GRU alphabet model |
| `GET` | `/api/sign-video?label=...` | Replay a saved personal sign recording |

## Sources & Credits

- Spatial feature and recurrent sequence approach adapted from [hthuwal/sign-language-gesture-recognition](https://github.com/hthuwal/sign-language-gesture-recognition) (MIT).
- Spatial CNN and personal alphabet workflow adapted from [loicmarie/sign-language-alphabet-recognizer](https://github.com/loicmarie/sign-language-alphabet-recognizer) (MIT).
- Trained ISL model uses AI4Bharat INCLUDE poses from OpenHands v1 (CC BY 4.0, https://doi.org/10.5281/zenodo.6674324).
- No alphabet model trained on another sign language is presented as ISL.
- SignBridge assists communication and does not replace certified interpreters in critical settings.
