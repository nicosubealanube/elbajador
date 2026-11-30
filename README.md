# El Bajador

Downloader simple de video (**MP4**) y música (**MP3**) para **YouTube**, **Twitter/X**, **Instagram** y **TikTok**, listo para usar desde computadora o celular y compartir en la nube.

## Deploy en la nube (gratis con Render)

Este proyecto incluye `Dockerfile` y `render.yaml` para desplegarlo en **Render**, **Railway**, **Koyeb** o **Fly.io**:

1. Entrá a [render.com](https://render.com) e iniciá sesión con GitHub.
2. Elegí **New → Web Service** (o **New → Blueprint** para detectar `render.yaml` automáticamente).
3. Conectá el repositorio `elbajador` y elegí **Docker** + plan **Free**.
4. Hacé clic en **Deploy** y en unos minutos vas a tener tu URL pública `https://elbajador.onrender.com` lista para compartir.

> **Variables de entorno opcionales:**
> - `MAX_CONCURRENT` (por defecto `3`, en `render.yaml` es `2`)
> - `MAX_FILESIZE` (por defecto `250M`, en `render.yaml` es `200M`)
> - `YTDLP_COOKIES_BASE64` (opcional: cookies en formato Netscape codificadas en base64 si alguna plataforma pide sesión desde IP de servidor)

## Uso local

Requiere Node.js, `yt-dlp` y `ffmpeg` (`brew install yt-dlp ffmpeg`):

```bash
npm start
```
