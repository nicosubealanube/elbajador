const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");

// Ensure Homebrew paths are available even if launched outside an interactive shell
const EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin"];
const ENV_PATH = [
  ...EXTRA_PATHS,
  ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
]
  .filter(Boolean)
  .filter((v, i, arr) => arr.indexOf(v) === i)
  .join(path.delimiter);

const SPAWN_ENV = { ...process.env, PATH: ENV_PATH };

// Allowed platforms: YouTube, Twitter/X, Instagram, TikTok
const ALLOWED_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "twitter.com",
  "x.com",
  "instagram.com",
  "tiktok.com",
];

// Active prepared files kept alive for TTL so mobile browsers (HEAD/Range/retries) never 404
const readyFiles = new Map();
const FILE_TTL_MS = 5 * 60 * 1000;

function isAllowedUrl(rawUrl) {
  if (typeof rawUrl !== "string") return { ok: false, error: "Pegá un link válido." };
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, error: "Pegá un link para descargar." };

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
  const matched = ALLOWED_DOMAINS.some(
    (domain) => host === domain || host.endsWith("." + domain)
  );

  if (!matched) {
    return {
      ok: false,
      error: "Solo se aceptan links de YouTube, Twitter/X, Instagram o TikTok.",
    };
  }

  return { ok: true, url: parsed.toString() };
}

function checkDependency(bin, flag = "--version") {
  try {
    execFileSync(bin, [flag], { env: SPAWN_ENV, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Cuerpo demasiado grande."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("JSON inválido."));
      }
    });
    req.on("error", reject);
  });
}

function cleanupTempDir(dirPath) {
  fs.rm(dirPath, { recursive: true, force: true }, () => {});
}

function cleanupAllTempDirs() {
  for (const [id, entry] of readyFiles.entries()) {
    clearTimeout(entry.timer);
    cleanupTempDir(entry.tmpDir);
    readyFiles.delete(id);
  }
}

function sanitizeDownloadFilename(name, ext) {
  const base = path
    .basename(name, path.extname(name))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `${base || "descarga"}.${ext}`;
}

function encodeContentDisposition(filename) {
  const asciiFallback = filename
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  const utf8Encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

function runDownload({ url, type }) {
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "downloader-"));
    const outputTemplate = path.join(tmpDir, "%(title).120B.%(ext)s");

    const args = [
      "--no-playlist",
      "--no-warnings",
      "--no-progress",
      "-o",
      outputTemplate,
    ];

    if (type === "audio") {
      args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
    } else {
      args.push(
        "-f",
        "bv*+ba/b",
        "-S",
        "res,fps,hdr:12,ext:mp4:m4a,br,size,acodec:aac",
        "--merge-output-format",
        "mp4",
        "--remux-video",
        "mp4"
      );
    }

    args.push("--", url);

    const child = spawn("yt-dlp", args, { env: SPAWN_ENV });

    let stderr = "";
    let stdout = "";

    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });

    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("error", (err) => {
      cleanupTempDir(tmpDir);
      if (err.code === "ENOENT") {
        reject(
          new Error(
            "No se encontró yt-dlp instalado. Instalalo con: brew install yt-dlp ffmpeg"
          )
        );
      } else {
        reject(new Error("Error al ejecutar yt-dlp: " + err.message));
      }
    });

    child.on("close", (code) => {
      if (code !== 0) {
        cleanupTempDir(tmpDir);
        const detail = (stderr || stdout).trim().split("\n").slice(-2).join(" ");
        reject(new Error(friendlyYtDlpError(detail)));
        return;
      }

      const expectedExt = type === "audio" ? "mp3" : "mp4";
      let files;
      try {
        files = fs
          .readdirSync(tmpDir)
          .filter((f) => !f.startsWith(".") && !f.endsWith(".part"));
      } catch {
        cleanupTempDir(tmpDir);
        reject(new Error("No se pudo leer el archivo descargado."));
        return;
      }

      const target =
        files.find((f) => f.toLowerCase().endsWith("." + expectedExt)) ||
        files[0];

      if (!target) {
        cleanupTempDir(tmpDir);
        reject(new Error("No se encontró ningún archivo descargado."));
        return;
      }

      const fullPath = path.join(tmpDir, target);
      const finalExt = path.extname(target).replace(/^\./, "") || expectedExt;
      const downloadName = sanitizeDownloadFilename(target, finalExt);

      resolve({ tmpDir, fullPath, downloadName, ext: finalExt });
    });
  });
}

function friendlyYtDlpError(raw) {
  const lower = (raw || "").toLowerCase();
  if (lower.includes("private") || lower.includes("login") || lower.includes("sign in")) {
    return "Este contenido es privado o requiere iniciar sesión en la plataforma.";
  }
  if (lower.includes("unavailable") || lower.includes("not found") || lower.includes("404")) {
    return "El video no está disponible o el link no existe.";
  }
  if (lower.includes("no video could be found") || lower.includes("no video formats found")) {
    return "No se encontró ningún video en ese link.";
  }
  if (lower.includes("ffmpeg")) {
    return "Falta ffmpeg para convertir el archivo. Instalalo con: brew install ffmpeg";
  }
  if (raw) {
    return `No se pudo descargar: ${raw.replace(/^ERROR:\s*/i, "")}`;
  }
  return "No se pudo descargar el contenido. Verificá que el link sea público y válido.";
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function serveStatic(req, res, filePath) {
  const ext = path.extname(filePath);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("No encontrado");
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Content-Length": content.length,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(content);
  });
}

function serveDownloadFile(req, res, id) {
  const entry = readyFiles.get(id);
  if (!entry) {
    return sendJson(res, 404, { error: "El archivo expiró. Volvé a descargarlo." });
  }

  let stat;
  try {
    stat = fs.statSync(entry.fullPath);
  } catch {
    clearTimeout(entry.timer);
    readyFiles.delete(id);
    cleanupTempDir(entry.tmpDir);
    return sendJson(res, 404, { error: "El archivo ya no está disponible." });
  }

  const totalSize = stat.size;
  const contentType = entry.ext === "mp3" ? "audio/mpeg" : "video/mp4";
  const baseHeaders = {
    "Content-Type": contentType,
    "Content-Disposition": encodeContentDisposition(entry.downloadName),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };

  if (req.method === "HEAD") {
    res.writeHead(200, { ...baseHeaders, "Content-Length": totalSize });
    res.end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const [startStr, endStr] = rangeHeader.replace(/^bytes=/, "").split("-");
    const start = startStr ? parseInt(startStr, 10) : 0;
    const end = endStr ? parseInt(endStr, 10) : totalSize - 1;

    if (
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      start < 0 ||
      end >= totalSize ||
      start > end
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
      res.end();
      return;
    }

    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${totalSize}`,
      "Content-Length": end - start + 1,
    });

    const stream = fs.createReadStream(entry.fullPath, { start, end });
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, { ...baseHeaders, "Content-Length": totalSize });
  const stream = fs.createReadStream(entry.fullPath);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

function getLocalNetworkAddresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        addresses.push(net.address);
      }
    }
  }
  return addresses;
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
  const pathname = parsedUrl.pathname;

  // Health / dependency status
  if (req.method === "GET" && pathname === "/api/status") {
    return sendJson(res, 200, {
      ok: true,
      ytDlp: checkDependency("yt-dlp", "--version"),
      ffmpeg: checkDependency("ffmpeg", "-version"),
    });
  }

  // Prepare download (video -> mp4, audio -> mp3)
  if (req.method === "POST" && pathname === "/api/download") {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }

    const type = body.type === "audio" ? "audio" : body.type === "video" ? "video" : null;
    if (!type) {
      return sendJson(res, 400, { error: "Tipo de descarga inválido." });
    }

    const check = isAllowedUrl(body.url);
    if (!check.ok) {
      return sendJson(res, 400, { error: check.error });
    }

    try {
      const result = await runDownload({ url: check.url, type });
      const id = crypto.randomUUID();

      const timer = setTimeout(() => {
        const entry = readyFiles.get(id);
        if (entry) {
          readyFiles.delete(id);
          cleanupTempDir(entry.tmpDir);
        }
      }, FILE_TTL_MS);

      readyFiles.set(id, { ...result, timer });
      return sendJson(res, 200, {
        id,
        filename: result.downloadName,
        downloadUrl: `/api/file/${id}`,
      });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // Serve prepared file (GET + HEAD + Range for mobile browsers)
  if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/api/file/")) {
    const id = pathname.slice("/api/file/".length);
    return serveDownloadFile(req, res, id);
  }

  // Static files
  if (req.method === "GET" || req.method === "HEAD") {
    const requested = pathname === "/" ? "/index.html" : pathname;
    const safePath = path.normalize(requested).replace(/^(\.\.[/\\])+/, "");
    const fullPath = path.join(PUBLIC_DIR, safePath);
    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end("Prohibido");
      return;
    }
    return serveStatic(req, res, fullPath);
  }

  res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Método no permitido");
});

process.on("SIGINT", () => {
  cleanupAllTempDirs();
  process.exit(0);
});

process.on("SIGTERM", () => {
  cleanupAllTempDirs();
  process.exit(0);
});

server.listen(PORT, HOST, () => {
  console.log(`El Bajador corriendo en:`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const ip of getLocalNetworkAddresses()) {
    console.log(`  Celular: http://${ip}:${PORT}`);
  }
});
