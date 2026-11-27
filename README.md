# Voicely - Multilingual Speech to Text

A small, self-hostable transcription app. It records from the browser, periodically sends the accumulated audio to a local faster-whisper model for live-updating text, and stores saved notes in PostgreSQL (or SQLite for a quick local run). Whisper auto-detects the spoken language, including Hindi and English.

## Features

- Browser microphone capture with incremental transcript updates.
- Self-hosted open-source `faster-whisper` inference; no third-party speech API key.
- Persistent history with create, list, edit, and delete operations.
- PostgreSQL via Docker Compose; SQLite is the default when running the API directly.
- HTTP API documentation at `/docs`.

## Run with Docker Compose

1. Install Docker Desktop / Docker Engine with Compose.
2. Copy `.env.example` to `.env` and set a unique `POSTGRES_PASSWORD`.
3. Run:

   ```sh
   docker compose up --build
   ```

4. Open <http://localhost:8000>. The first startup downloads the selected Whisper model, so allow time and disk space (the `small` model is roughly 500 MB).

Use headphones or pause briefly while the app processes audio. Each live update re-transcribes the audio captured so far, which is intentionally simple for this MVP and becomes slower as a recording grows.

## Run the API directly

Python 3.11+ and FFmpeg are required. Create a virtual environment, install dependencies, and start the server:

```sh
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
# source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```

You can also run `main.py` directly from VS Code; the server will be available at <http://127.0.0.1:8000>.

By default, this creates `transcriptions.db` in the current directory. For PostgreSQL, set `DATABASE_URL`, for example:

```text
postgresql+psycopg://user:password@localhost:5432/speech
```

The browser requires microphone permission. In production, serve the app over HTTPS (localhost is permitted for development). A CPU host can use `WHISPER_MODEL=tiny` or `base` for lower latency; larger models generally improve quality but use more memory and compute.

## API

- `POST /api/transcribe` - multipart form field `audio`; transcribes without saving audio.
- `GET /api/transcriptions` - list saved transcriptions.
- `POST /api/transcriptions` - save `{ "title", "text", "language" }`.
- `PUT /api/transcriptions/{id}` - update `{ "title", "text" }`.
- `DELETE /api/transcriptions/{id}` - delete a saved transcription.

## Deployment

Push this folder to a GitHub repository, then deploy the Docker image to a container platform such as Render, Railway, Fly.io, or an AWS/Azure/GCP container service. Configure a persistent PostgreSQL service and set `DATABASE_URL` to its private connection string. Also set a strong `POSTGRES_PASSWORD` if using the included Compose file. Expose port `8000`, enable HTTPS, and allow sufficient RAM, disk space, and startup time for the Whisper model download. Do not expose the database publicly.

This source package is not published or deployed automatically; those steps require access to your GitHub and hosting accounts.

## MVP limitations

- The live interface reprocesses the accumulated recording every five seconds rather than maintaining a streaming model session. This keeps inference self-hosted and implementation compact, but latency and compute cost grow with recording length.
- Transcription is best-effort; accents, background noise, very short speech chunks, and mixed-language speech can affect accuracy. `small` is the default model; test model sizes and CPU/GPU settings for your target environment.
- This starter has no user authentication or per-user data isolation. Add those before using it with sensitive or multi-user data.
