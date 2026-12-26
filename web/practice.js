"use strict";
const demos = {
  "Hello": {
    video: "yBQA3coUjH0",
    movement: "Raise a flat hand beside your forehead, as in a salute, then move it away from your head."
  },
  "Thank you": {
    video: "wK8amEJAK1Y",
    movement: "Begin with a flat hand near your chin, fingertips upward. Move your hand forward and down away from your face."
  }
};

let practiceTarget = "";
const practiceSelect = document.getElementById("practiceSign");
const demoFrame = document.getElementById("demoFrame");
const playDemo = document.getElementById("playDemo");
const feedback = document.getElementById("practiceFeedback");
const cameraFeedback = document.getElementById("cameraPracticeFeedback");

document.getElementById("jumpPractice").addEventListener("click", () => {
  document.getElementById("practice").scrollIntoView({ behavior: "smooth", block: "start" });
  practiceSelect.focus({ preventScroll: true });
});

function updateDemo() {
  document.getElementById("movement").textContent = demos[practiceSelect.value].movement;
  demoFrame.removeAttribute("src");
  demoFrame.hidden = true;
  playDemo.hidden = false;
  feedback.textContent = "";
  cameraFeedback.textContent = "";
  practiceTarget = "";
}

practiceSelect.addEventListener("change", updateDemo);
playDemo.addEventListener("click", () => {
  demoFrame.src = "https://www.youtube-nocookie.com/embed/" + demos[practiceSelect.value].video + "?autoplay=1";
  demoFrame.hidden = false;
  playDemo.hidden = true;
});

document.getElementById("practiceCamera").addEventListener("click", () => {
  practiceTarget = practiceSelect.value;
  document.getElementById("recognitionMode").value = "greetings";
  feedback.textContent = "Return to the camera above and press Recognize sign. Target: " + practiceTarget;
  cameraFeedback.textContent = "Practice target: " + practiceTarget;
  const button = document.getElementById("cameraButton");
  if (button.textContent === "Start camera") button.click();
  document.querySelector(".camera-panel").scrollIntoView({ behavior: "smooth", block: "center" });
});

document.getElementById("teachSign").addEventListener("click", async () => {
  if (busy) return;
  const label = practiceSelect.value;
  if (activeVideo !== document.getElementById("video")) {
    await toggleCamera("video", "cameraEmpty");
  }
  if (!stream || activeVideo !== document.getElementById("video")) return;
  practiceTarget = label;
  busy = true;
  controls();
  const current = generation;
  const teachButton = document.getElementById("teachSign");
  teachButton.disabled = true;
  document.querySelector(".camera-panel").scrollIntoView({ behavior: "smooth", block: "center" });
  let saved = 0;
  const show = message => {
    cameraFeedback.textContent = message;
    feedback.textContent = message;
  };
  try {
    for (let i = 1; i <= 3; i++) {
      const display = message => {
        if (current === generation) show(`${label} · Clip ${i}/3 · ${message}`);
      };
      await countdown(display);
      if (current !== generation || !stream) return;
      const clip = await record(document.getElementById("video"), display);
      if (current !== generation) return;
      show(`Processing example ${i}/3…`);
      await api("/api/samples?label=" + encodeURIComponent(label), { method: "POST", body: clip });
      saved++;
    }
    show(`Saved 3 examples of ${label}. Press Recognize sign to test a fresh attempt.`);
    await refresh();
  } catch (error) {
    show(`Saved ${saved}/3 examples. ${error.message}`);
  } finally {
    busy = false;
    teachButton.disabled = false;
    controls();
  }
});

window.addEventListener("signbridge:prediction", event => {
  if (!practiceTarget) return;
  const label = event.detail.label;
  feedback.textContent = !label
    ? "Uncertain. Try again with your hands and shoulders clearly visible."
    : label.toLowerCase() === practiceTarget.toLowerCase()
      ? `Great match! The model predicted "${label}".`
      : `Model predicted "${label}". Practice target is "${practiceTarget}".`;
  cameraFeedback.textContent = feedback.textContent;
});

window.addEventListener("pagehide", () => demoFrame.removeAttribute("src"));
window.addEventListener("hashchange", () => {
  if (location.hash !== "#translate" && location.hash !== "") updateDemo();
});

updateDemo();
