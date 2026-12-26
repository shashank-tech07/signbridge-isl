"use strict";
/**
 * Optional client-side real-time hand landmark overlay powered by MediaPipe Tasks Vision.
 * Never fabricates landmarks: if offline or unavailable, cleanly reports fallback status.
 */
(() => {
  const CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17]
  ];

  let handLandmarker = null;
  let loadPromise = null;
  let rafId = null;
  let activeVideo = null;
  let activeCanvas = null;
  let enabled = true;
  let lastVideoTime = -1;

  function setStatus(text, active = false) {
    const badge = document.getElementById("landmarkState");
    if (!badge) return;
    badge.textContent = text;
    badge.classList.toggle("active", active);
  }

  async function ensureModel() {
    if (handLandmarker) return handLandmarker;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      setStatus("Landmarks: Loading…", false);
      const vision = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs");
      const fileset = await vision.FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm"
      );
      handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 2
      });
      return handLandmarker;
    })().catch(() => {
      loadPromise = null;
      return null;
    });

    return loadPromise;
  }

  function clearCanvas(canvas) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawHands(canvas, video, hands) {
    const rect = video.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    if (!hands || !hands.length) return;

    // Match object-fit: contain letterboxing accurately
    const vw = video.videoWidth || width;
    const vh = video.videoHeight || height;
    const scale = Math.min(width / vw, height / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const offsetX = (width - drawW) / 2;
    const offsetY = (height - drawH) / 2;

    hands.forEach((landmarks, handIdx) => {
      const strokeColor = handIdx === 0 ? "rgba(56, 189, 248, 0.9)" : "rgba(45, 212, 191, 0.9)";
      const dotColor = handIdx === 0 ? "#2dd4bf" : "#38bdf8";

      ctx.lineWidth = 2.2;
      ctx.strokeStyle = strokeColor;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (const [a, b] of CONNECTIONS) {
        const p1 = landmarks[a];
        const p2 = landmarks[b];
        if (!p1 || !p2) continue;
        ctx.moveTo(offsetX + p1.x * drawW, offsetY + p1.y * drawH);
        ctx.lineTo(offsetX + p2.x * drawW, offsetY + p2.y * drawH);
      }
      ctx.stroke();

      for (let i = 0; i < landmarks.length; i++) {
        const p = landmarks[i];
        const x = offsetX + p.x * drawW;
        const y = offsetY + p.y * drawH;
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.beginPath();
        ctx.arc(x, y, isTip ? 4.2 : 2.8, 0, Math.PI * 2);
        ctx.fillStyle = isTip ? "#ffffff" : dotColor;
        ctx.fill();
        ctx.strokeStyle = dotColor;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    });
  }

  function loop() {
    if (!activeVideo || !activeCanvas || !enabled) return;
    if (activeVideo.readyState >= 2 && handLandmarker) {
      const now = performance.now();
      if (activeVideo.currentTime !== lastVideoTime) {
        lastVideoTime = activeVideo.currentTime;
        try {
          const result = handLandmarker.detectForVideo(activeVideo, now);
          const hands = result.landmarks || [];
          drawHands(activeCanvas, activeVideo, hands);
          setStatus(
            hands.length ? `Landmarks: ${hands.length} hand${hands.length > 1 ? "s" : ""}` : "Landmarks: Active",
            hands.length > 0
          );
        } catch {
          // Skip transient frame errors
        }
      }
    }
    rafId = requestAnimationFrame(loop);
  }

  async function start(video, canvas) {
    stop();
    activeVideo = video;
    activeCanvas = canvas;
    if (!enabled) {
      setStatus("Landmarks: Off", false);
      return;
    }
    const model = await ensureModel();
    if (!model) {
      setStatus("Landmarks: Server-only", false);
      return;
    }
    if (activeVideo !== video || !enabled) return;
    setStatus("Landmarks: Active", false);
    lastVideoTime = -1;
    rafId = requestAnimationFrame(loop);
  }

  function stop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    clearCanvas(activeCanvas);
    activeVideo = null;
    activeCanvas = null;
    setStatus(enabled ? "Landmarks: Idle" : "Landmarks: Off", false);
  }

  function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      clearCanvas(activeCanvas);
      setStatus("Landmarks: Off", false);
    } else if (activeVideo && activeCanvas) {
      start(activeVideo, activeCanvas);
    } else {
      setStatus("Landmarks: Idle", false);
    }
  }

  window.SignBridgeLandmarks = { start, stop, setEnabled };
})();
