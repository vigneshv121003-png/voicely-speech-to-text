import logging
import os
import tempfile
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Annotated

import uvicorn
from faster_whisper import WhisperModel
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import DateTime, String, Text, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger(__name__)

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./transcriptions.db")
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "cpu")
WHISPER_COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")

engine_options = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=engine_options)
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Transcription(Base):
    __tablename__ = "transcriptions"

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    language: Mapped[str | None] = mapped_column(String(20), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False
    )


class TranscriptionUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    text: str = Field(min_length=1)


class TranscriptionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    text: str
    language: str | None
    created_at: datetime
    updated_at: datetime


class TranscriptionCreate(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    text: str = Field(min_length=1)
    language: str | None = Field(default=None, max_length=20)


whisper_model: WhisperModel | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global whisper_model
    Base.metadata.create_all(engine)
    logger.info("Loading faster-whisper model '%s' on %s", WHISPER_MODEL, WHISPER_DEVICE)
    whisper_model = WhisperModel(
        WHISPER_MODEL,
        device=WHISPER_DEVICE,
        compute_type=WHISPER_COMPUTE_TYPE,
    )
    yield
    whisper_model = None


app = FastAPI(title="Speech to Text", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=Path(__file__).parent / "static"), name="static")


@app.get("/", include_in_schema=False)
def home() -> FileResponse:
    return FileResponse(Path(__file__).parent / "static" / "index.html")


@app.post("/api/transcribe")
async def transcribe(audio: Annotated[UploadFile, File()]) -> dict[str, str | None]:
    if whisper_model is None:
        raise HTTPException(status_code=503, detail="Transcription model is not ready.")

    suffix = Path(audio.filename or "").suffix[:10] or ".webm"
    temp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_audio:
            temp_path = temp_audio.name
            while chunk := await audio.read(1024 * 1024):
                temp_audio.write(chunk)
        if os.path.getsize(temp_path) == 0:
            raise HTTPException(status_code=422, detail="The audio recording is empty.")

        segments, info = whisper_model.transcribe(
            temp_path,
            language=None,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
        return {"text": text, "language": info.language if text else None}
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Audio transcription failed")
        raise HTTPException(status_code=422, detail="Could not transcribe this audio recording.") from exc
    finally:
        await audio.close()
        if temp_path and os.path.exists(temp_path):
            os.remove(temp_path)


@app.get("/api/transcriptions", response_model=list[TranscriptionRead])
def list_transcriptions() -> list[Transcription]:
    with SessionLocal() as db:
        return list(db.scalars(select(Transcription).order_by(Transcription.created_at.desc())).all())


@app.post("/api/transcriptions", response_model=TranscriptionRead, status_code=201)
def create_transcription(payload: TranscriptionCreate) -> Transcription:
    title = payload.title.strip()
    text = payload.text.strip()
    if not title or not text:
        raise HTTPException(status_code=422, detail="Title and transcript cannot be blank.")
    with SessionLocal() as db:
        item = Transcription(title=title, text=text, language=payload.language)
        db.add(item)
        db.commit()
        db.refresh(item)
        return item


@app.put("/api/transcriptions/{transcription_id}", response_model=TranscriptionRead)
def update_transcription(transcription_id: int, payload: TranscriptionUpdate) -> Transcription:
    title = payload.title.strip()
    text = payload.text.strip()
    if not title or not text:
        raise HTTPException(status_code=422, detail="Title and transcript cannot be blank.")
    with SessionLocal() as db:
        item = db.get(Transcription, transcription_id)
        if item is None:
            raise HTTPException(status_code=404, detail="Transcription not found.")
        item.title = title
        item.text = text
        db.commit()
        db.refresh(item)
        return item


@app.delete("/api/transcriptions/{transcription_id}", status_code=204)
def delete_transcription(transcription_id: int) -> None:
    with SessionLocal() as db:
        item = db.get(Transcription, transcription_id)
        if item is None:
            raise HTTPException(status_code=404, detail="Transcription not found.")
        db.delete(item)
        db.commit()


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
