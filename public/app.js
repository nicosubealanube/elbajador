const urlInput = document.getElementById("url-input");
const pasteBtn = document.getElementById("paste-btn");
const clearBtn = document.getElementById("clear-btn");
const btnVideo = document.getElementById("btn-video");
const btnAudio = document.getElementById("btn-audio");
const statusBox = document.getElementById("status");
const spinner = document.getElementById("spinner");
const statusText = document.getElementById("status-text");
const downloadLink = document.getElementById("download-link");

const ALLOWED_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "twitter.com",
  "x.com",
  "instagram.com",
  "tiktok.com",
];

const canReadClipboard =
  window.isSecureContext &&
  navigator.clipboard &&
  typeof navigator.clipboard.readText === "function";

let busy = false;

function updateInputActions() {
  const hasValue = Boolean(urlInput.value.trim());
  clearBtn.hidden = busy || !hasValue;
  pasteBtn.hidden = busy || hasValue || !canReadClipboard;
}

function setStatus(message, kind = "info", fileInfo = null) {
  statusBox.hidden = false;
  statusBox.className = `status ${kind}`;
  spinner.hidden = kind !== "loading";
  statusText.textContent = message;

  if (fileInfo && fileInfo.downloadUrl) {
    downloadLink.href = fileInfo.downloadUrl;
    downloadLink.setAttribute("download", fileInfo.filename || "");
    downloadLink.hidden = false;
  } else {
    downloadLink.hidden = true;
    downloadLink.removeAttribute("href");
  }
}

function hideStatus() {
  statusBox.hidden = true;
  downloadLink.hidden = true;
}

function setBusy(state) {
  busy = state;
  urlInput.disabled = state;
  btnVideo.disabled = state;
  btnAudio.disabled = state;
  updateInputActions();
}

function validateUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Pegá un link para descargar." };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "El texto pegado no es un link válido." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "El link debe empezar con http:// o https://." };
  }

  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_DOMAINS.some(
    (d) => host === d || host.endsWith("." + d)
  );
  if (!allowed) {
    return {
      ok: false,
      error: "Solo se aceptan links de YouTube, Twitter/X, Instagram o TikTok.",
    };
  }

  return { ok: true, url: parsed.toString() };
}

async function startDownload(type) {
  if (busy) return;

  // Dismiss mobile keyboard so progress/download prompt is clearly visible
  urlInput.blur();

  const check = validateUrl(urlInput.value);
  if (!check.ok) {
    setStatus(check.error, "error");
    urlInput.focus();
    return;
  }

  setBusy(true);
  setStatus(
    type === "audio"
      ? "Descargando y convirtiendo a MP3..."
      : "Descargando video MP4...",
    "loading"
  );

  try {
    const res = await fetch("/api/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: check.url, type }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || "No se pudo completar la descarga.");
    }

    setStatus(`Listo: ${data.filename}`, "success", data);

    // Direct navigation works reliably on iOS Safari & Android Chrome
    // without leaving the page because the server sends Content-Disposition: attachment
    window.location.assign(data.downloadUrl);
  } catch (err) {
    setStatus(err.message || "Ocurrió un error al descargar.", "error");
  } finally {
    setBusy(false);
  }
}

urlInput.addEventListener("input", () => {
  updateInputActions();
  if (!busy) hideStatus();
});

pasteBtn.addEventListener("click", async () => {
  if (busy || !canReadClipboard) return;
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      urlInput.value = text.trim();
      updateInputActions();
      hideStatus();
    }
  } catch {
    urlInput.focus();
  }
});

clearBtn.addEventListener("click", () => {
  urlInput.value = "";
  updateInputActions();
  hideStatus();
  urlInput.focus();
});

btnVideo.addEventListener("click", () => startDownload("video"));
btnAudio.addEventListener("click", () => startDownload("audio"));

updateInputActions();
