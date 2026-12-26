"""Landmark extraction and preprocessing for isolated signs."""
import os
import tempfile

import cv2
import numpy as np


def extract(video_bytes: bytes) -> np.ndarray:
    """Return T x 67 x 2 normalized landmarks in pose/left/right order."""
    import mediapipe as mp

    path = None
    frames = []
    try:
        with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as f:
            f.write(video_bytes)
            path = f.name
        cap = cv2.VideoCapture(path)
        try:
            with mp.solutions.pose.Pose(
                model_complexity=1, min_detection_confidence=0.5,
                min_tracking_confidence=0.5
            ) as pose, mp.solutions.hands.Hands(
                max_num_hands=2, min_detection_confidence=0.5,
                min_tracking_confidence=0.5
            ) as hands:
                while len(frames) < 300:
                    ok, image = cap.read()
                    if not ok:
                        break
                    rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
                    p = pose.process(rgb).pose_landmarks
                    h = hands.process(rgb).multi_hand_landmarks or []
                    row = np.full((67, 2), np.nan, dtype=np.float32)
                    if p:
                        row[:25] = [(v.x, v.y) for v in p.landmark[:25]]
                        detected = [np.array([(v.x, v.y) for v in hand.landmark],
                                             dtype=np.float32) for hand in h]
                        if len(detected) == 2:
                            direct = sum(np.linalg.norm(detected[i][0] - row[15+i]) for i in range(2))
                            swapped = sum(np.linalg.norm(detected[1-i][0] - row[15+i]) for i in range(2))
                            if swapped < direct:
                                detected.reverse()
                            row[25:46], row[46:67] = detected
                        elif detected:
                            wrist = detected[0][0]
                            side = int(np.linalg.norm(wrist-row[16]) < np.linalg.norm(wrist-row[15]))
                            row[25+21*side:46+21*side] = detected[0]
                    frames.append(row)
        finally:
            cap.release()
    finally:
        if path and os.path.exists(path):
            os.unlink(path)
    return validate_frames(frames)


def validate_frames(frames):
    if len(frames) < 5:
        raise ValueError("Video could not be decoded or is too short.")
    seq = np.stack(frames)
    if np.isfinite(seq[:, 25:]).sum() < 42:
        raise ValueError("No reliable hands detected. Keep your hands and shoulders in view.")
    if np.isfinite(seq[:, 11:13]).sum() < 20:
        raise ValueError("Shoulders were not detected reliably. Move back from the camera.")
    return seq


def fill_missing(seq):
    result = seq.copy()
    t = np.arange(len(result))
    for j in range(result.shape[1]):
        for c in range(2):
            valid = np.isfinite(result[:, j, c])
            result[:, j, c] = np.interp(t, t[valid], result[valid, j, c]) if valid.any() else 0
    return result


def include_input(seq):
    """Match INCLUDE's 25 pose + 21 + 21 xy pixel features, padded to 169."""
    seq = seq[:169]
    seq = fill_missing(seq) * np.array([1920, 1080], dtype=np.float32)
    out = np.zeros((169, 134), dtype=np.float32)
    out[:len(seq)] = seq.reshape(len(seq), 134)
    return out


def template_input(seq):
    """Shoulder-normalized, fixed-length features for personal examples."""
    seq = fill_missing(seq)
    center = (seq[:, 11:12] + seq[:, 12:13]) / 2
    scale = np.maximum(np.linalg.norm(seq[:, 11] - seq[:, 12], axis=1), 0.05)
    seq = (seq - center) / scale[:, None, None]
    t = np.linspace(0, len(seq)-1, 32)
    return np.stack([np.interp(t, np.arange(len(seq)), seq[:, j, c])
                     for j in range(67) for c in range(2)], axis=1).astype(np.float32)
