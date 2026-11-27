const recordButton = document.querySelector("#record-button");
const recordLabel = document.querySelector("#record-label");
const recordHint = document.querySelector("#record-hint");
const recordingStatus = document.querySelector("#recording-status");
const liveTranscript = document.querySelector("#live-transcript");
const languageLabel = document.querySelector("#language-label");
const saveButton = document.querySelector("#save-button");
const historyList = document.querySelector("#history-list");
const historyCount = document.querySelector("#history-count");

let mediaRecorder;
let audioStream;
let audioChunks = [];
let currentText = "";
let currentLanguage = null;
let transcriptionQueue = Promise.resolve();
let recording = false;
let finalizing = false;
let saving = false;

function updateSaveButton() {
  saveButton.disabled = recording || finalizing || saving || !currentText.trim();
}

async function request(path, options = {}) {
  const response = await fetch(path, options);
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      message = body.detail || message;
    } catch {
      // Keep the HTTP status as the user-facing error when the response is not JSON.
    }
    throw new Error(message);
  }
  return response.status === 204 ? null : response.json();
}

function showTranscript(text, language) {
  currentText = text;
  currentLanguage = language || currentLanguage;
  liveTranscript.textContent = text || "Listening…";
  liveTranscript.classList.toggle("has-text", Boolean(text));
  languageLabel.textContent = `Language: ${currentLanguage || "auto-detect"}`;
  updateSaveButton();
}

async function transcribeSnapshot(final = false) {
  const audio = new Blob(audioChunks, { type: mediaRecorder?.mimeType || "audio/webm" });
  if (!audio.size) return;

  recordingStatus.innerHTML = '<span class="status-dot"></span> Transcribing';
  const form = new FormData();
  const extension = audio.type.includes("mp4") ? "mp4" : "webm";
  form.append("audio", audio, `recording.${extension}`);
  const result = await request("/api/transcribe", { method: "POST", body: form });
  if (result.text) showTranscript(result.text, result.language);
  recordingStatus.innerHTML = `<span class="status-dot"></span> ${final ? "Ready to save" : "Listening"}`;
}

function queueTranscription(final = false) {
  transcriptionQueue = transcriptionQueue
    .then(() => transcribeSnapshot(final))
    .catch((error) => {
      recordingStatus.innerHTML = '<span class="status-dot"></span> Error';
      recordHint.textContent = error.message;
      updateSaveButton();
    });
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    throw new Error("Audio recording is not supported in this browser. Try a current version of Chrome or Edge over HTTPS.");
  }
  audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const preferredType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
    .find((type) => MediaRecorder.isTypeSupported(type));
  mediaRecorder = new MediaRecorder(audioStream, preferredType ? { mimeType: preferredType } : undefined);
  audioChunks = [];
  currentText = "";
  currentLanguage = null;
  finalizing = false;
  showTranscript("", null);
  liveTranscript.innerHTML = '<span class="placeholder">Listening for speech…</span>';
  liveTranscript.classList.remove("has-text");
  mediaRecorder.addEventListener("dataavailable", (event) => {
    if (event.data.size) {
      audioChunks.push(event.data);
      if (recording) queueTranscription();
    }
  });
  mediaRecorder.addEventListener("stop", async () => {
    try {
      await transcriptionQueue;
      queueTranscription(true);
      await transcriptionQueue;
    } finally {
      audioStream?.getTracks().forEach((track) => track.stop());
      audioStream = null;
      finalizing = false;
      updateSaveButton();
    }
  });

  recording = true;
  updateSaveButton();
  mediaRecorder.start(5000);
  recordButton.classList.add("is-recording");
  recordButton.setAttribute("aria-label", "Stop recording");
  recordLabel.textContent = "Recording in progress";
  recordHint.textContent = "Keep speaking naturally. Hindi and English are auto-detected.";
  recordingStatus.innerHTML = '<span class="status-dot"></span> Listening';
}

function stopRecording() {
  if (!mediaRecorder || mediaRecorder.state === "inactive") return;
  recording = false;
  finalizing = true;
  updateSaveButton();
  mediaRecorder.stop();
  recordButton.classList.remove("is-recording");
  recordButton.setAttribute("aria-label", "Start recording");
  recordLabel.textContent = "Recording stopped";
  recordHint.textContent = "Review your transcript, then save it to your history.";
  recordingStatus.innerHTML = '<span class="status-dot"></span> Finishing';
}

recordButton.addEventListener("click", async () => {
  try {
    if (recording) stopRecording();
    else await startRecording();
  } catch (error) {
    recordingStatus.innerHTML = '<span class="status-dot"></span> Error';
    recordHint.textContent = error.message;
  }
});

saveButton.addEventListener("click", async () => {
  const text = currentText.trim();
  if (!text || recording || finalizing || saving) return;
  saving = true;
  updateSaveButton();
  try {
    await request("/api/transcriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: `Voice note · ${new Date().toLocaleDateString()}`,
        text,
        language: currentLanguage,
      }),
    });
    await loadHistory();
    recordingStatus.innerHTML = '<span class="status-dot"></span> Saved';
  } catch (error) {
    window.alert(`Could not save transcription: ${error.message}`);
  } finally {
    saving = false;
    updateSaveButton();
  }
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function formatDate(value) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

async function loadHistory() {
  historyList.innerHTML = '<div class="empty-state card">Loading your saved transcriptions…</div>';
  try {
    const items = await request("/api/transcriptions");
    historyCount.textContent = items.length;
    if (!items.length) {
      historyList.innerHTML = '<div class="empty-state card">No saved transcriptions yet. Record a note to get started.</div>';
      return;
    }
    historyList.innerHTML = items.map((item) => `
      <article class="history-card card">
        <div class="history-card-top">
          <div>
            <h3>${escapeHtml(item.title)}</h3>
            <p class="meta">${escapeHtml(formatDate(item.created_at))} · ${escapeHtml(item.language || "Language unknown")}</p>
          </div>
          <div class="actions">
            <button class="icon-button" type="button" data-edit="${item.id}" aria-label="Edit ${escapeHtml(item.title)}">Edit</button>
            <button class="icon-button danger" type="button" data-delete="${item.id}" aria-label="Delete ${escapeHtml(item.title)}">Delete</button>
          </div>
        </div>
        <p class="transcript-copy">${escapeHtml(item.text)}</p>
      </article>
    `).join("");
  } catch (error) {
    historyCount.textContent = "—";
    historyList.innerHTML = `<div class="empty-state card error-state">Could not load history: ${escapeHtml(error.message)}</div>`;
  }
}

historyList.addEventListener("click", async (event) => {
  const editButton = event.target.closest("[data-edit]");
  const deleteButton = event.target.closest("[data-delete]");
  if (editButton) {
    try {
      const items = await request("/api/transcriptions");
      const item = items.find((entry) => entry.id === Number(editButton.dataset.edit));
      if (!item) throw new Error("Transcription not found.");
      const title = window.prompt("Edit title:", item.title);
      if (title === null) return;
      const text = window.prompt("Edit transcript:", item.text);
      if (text === null) return;
      await request(`/api/transcriptions/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), text: text.trim() }),
      });
      await loadHistory();
    } catch (error) {
      window.alert(`Could not edit transcription: ${error.message}`);
    }
  }
  if (deleteButton) {
    if (!window.confirm("Delete this transcription? This cannot be undone.")) return;
    try {
      await request(`/api/transcriptions/${deleteButton.dataset.delete}`, { method: "DELETE" });
      await loadHistory();
    } catch (error) {
      window.alert(`Could not delete transcription: ${error.message}`);
    }
  }
});

document.querySelector("#refresh-button").addEventListener("click", loadHistory);
loadHistory();
