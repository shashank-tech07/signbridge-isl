"""Extract landmarks using the Holistic pipeline used by OpenHands."""
import os
import tempfile
import cv2
import numpy as np
from .features import validate_frames


def source_scales(width, height):
    """Match the released pose scaling for 16:9 source recordings."""
    return width * (9 / 16), height * (16 / 9)


def extract_holistic(video):
    import mediapipe as mp
    path = None
    frames = []
    try:
        with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as f:
            f.write(video)
            path = f.name
        cap = cv2.VideoCapture(path)
        try:
            # The full pose model ships with MediaPipe and works offline.
            with mp.solutions.holistic.Holistic(model_complexity=1) as model:
                while len(frames) < 300:
                    ok, image = cap.read()
                    if not ok:
                        break
                    height, width = image.shape[:2]
                    # The released poses were scaled with image height for x
                    # and width for y on 16:9 source videos. Match that convention
                    # independently of the current camera's aspect ratio.
                    x_scale, y_scale = source_scales(width, height)
                    result = model.process(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
                    row = np.full((67, 2), np.nan, dtype=np.float32)
                    if result.pose_landmarks:
                        # The released OpenHands poses use pixel coordinates.
                        row[:25] = [(p.x * x_scale, p.y * y_scale) if p.visibility >= .25 else (np.nan, np.nan)
                                    for p in result.pose_landmarks.landmark[:25]]
                        for offset, hand in ((25, result.left_hand_landmarks), (46, result.right_hand_landmarks)):
                            if hand:
                                row[offset:offset+21] = [(p.x * x_scale, p.y * y_scale) for p in hand.landmark]
                    frames.append(row)
        finally:
            cap.release()
    finally:
        if path and os.path.exists(path):
            os.unlink(path)
    return validate_frames(frames)
