"""Settings of the speech service, from the environment (systemd `Environment=`, or compose).

`STT_ENGINE` (parakeet: the only one since Whisper was dropped, 2026-12-16), `PARAKEET_DIR`, `STT_THREADS`,
`TTS_ENGINE` (pocket | kokoro, plus chatterbox when the local add-on is there: the engine of /tts and /tts/stream),
`TTS_VOICE`, `TTS_THREADS`, `TURN_MODEL`, `VOICE_SVC_HOME` (models in `$VOICE_SVC_HOME/models`; the image sets `/`).

- `SPEECH_HOST` / `SPEECH_PORT` (`VOICE_HOST` / `VOICE_PORT`, the old image's names, still work): where to listen
  (default 127.0.0.1:8110).
- `SPEECH_EXTRA_PORTS`: more ports on the same host, e.g. `8121` (voice-core's call engine's TTS address).
- `SPEECH_PRELOAD`: engines loaded at start (default `parakeet,turn,silero,<TTS_ENGINE>`); the rest load on first use.
  Names: parakeet, turn, silero, pocket, kokoro (and chatterbox with the add-on).
- `SPEECH_WARMUP=0`: skip the one warm-up synthesis/inference after each load.
- `SPEECH_DOWNLOAD=0`: never download a model (models.py); a missing one makes its engine unavailable.
- `SPEECH_SLOTS`: jobs at once per engine, e.g. `pocket=2,kokoro=2,stt=2` (defaults below, measured).
- `SPEECH_CALL_ENGINE` / `SPEECH_CALL_VOICE`: default engine/voice of `WS /tts` (the phone contract), default kokoro /
  af_heart.
- `KOKORO_THREADS` (6), `KOKORO_MODEL` / `KOKORO_VOICES`.
- Meeting mode (speech/meeting.py: POST /utt, POST /cluster; build's MEETING_SVC): on unless `SPEECH_MEETING=0`;
  `MEETING_IDLE_S` (900: TitaNet + segmentation dropped after that long without a meeting request), `TITANET_MODEL`,
  `SEGMENT_MODEL`.
- Chatterbox (`addons/`, local only, never exported or built into the image): see addons/chatterbox.py. Its settings
  (`CHATTERBOX_*`) are read here so the core can route requests to it when it is present.
"""
from __future__ import annotations

import importlib.util
import os
from dataclasses import dataclass, field
from pathlib import Path


def _addon_present() -> bool:
    try:
        return importlib.util.find_spec("addons.chatterbox") is not None
    except (ImportError, ValueError):
        return False


CHATTERBOX_ADDON = _addon_present()
ENGINES_TTS = ("pocket", "kokoro") + (("chatterbox",) if CHATTERBOX_ADDON else ())
ALIASES = {"kokoro-onnx": "kokoro"}
POCKET_VOICES = ["alba", "anna", "azelma", "bill_boerst", "caro_davy", "charles", "cosette", "eponine", "eve",
                 "fantine", "george", "jane", "javert", "jean", "marius", "mary", "michael", "paul",
                 "peter_yearsley", "stuart_bell", "vera",
                 "jarvis"]  # shipped with the service (speech/voices/, VOICES.md), not from Hugging Face
# chatterbox: requests waiting on the GPU worker (they only wait; its own scheduler runs one piece at a time)
DEFAULT_SLOTS = {"pocket": 2, "kokoro": 2, "stt": 2, "chatterbox": 6}
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_TTS_CHARS = 2000


def _env(k: str, d: str = "") -> str:
    return os.environ.get(k, d)


def _pairs(spec: str) -> dict[str, str]:
    return {k.strip(): v.strip() for k, v in (p.split(":", 1) for p in spec.split(",") if ":" in p)}


def _slots(spec: str) -> dict[str, int]:
    out = dict(DEFAULT_SLOTS)
    for part in spec.split(","):
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = max(1, int(v))
    return out


def _engine(v: str) -> str:
    v = v.lower()
    return ALIASES.get(v, v)


@dataclass
class Settings:
    root: Path = field(default_factory=lambda: Path(_env("VOICE_SVC_HOME", str(Path.home() / ".local/opt/voice-svc"))))
    host: str = field(default_factory=lambda: _env("SPEECH_HOST", _env("VOICE_HOST", "127.0.0.1")))
    port: int = field(default_factory=lambda: int(_env("SPEECH_PORT", _env("VOICE_PORT", "8110"))))
    stt_engine: str = field(default_factory=lambda: _env("STT_ENGINE", "parakeet").lower())
    stt_threads: int = field(default_factory=lambda: int(_env("STT_THREADS", "8")))
    tts_engine: str = field(default_factory=lambda: _engine(_env("TTS_ENGINE", "pocket")))
    tts_voice: str = field(default_factory=lambda: _env("TTS_VOICE", ""))
    tts_threads: int = field(default_factory=lambda: int(_env("TTS_THREADS", "4")))
    kokoro_threads: int = field(default_factory=lambda: int(_env("KOKORO_THREADS", "6")))
    call_engine: str = field(default_factory=lambda: _engine(_env("SPEECH_CALL_ENGINE", "kokoro")))
    call_voice: str = field(default_factory=lambda: _env("SPEECH_CALL_VOICE", ""))
    preload: list[str] = field(default_factory=list)
    slots: dict[str, int] = field(default_factory=lambda: _slots(_env("SPEECH_SLOTS", "")))
    parakeet_dir: Path | None = None
    turn_model: Path | None = None
    silero_model: Path | None = None
    kokoro_model: Path | None = None
    kokoro_voices: Path | None = None
    titanet_model: Path | None = None
    segment_model: Path | None = None
    meeting: bool = field(default_factory=lambda: _env("SPEECH_MEETING", "1") != "0")
    meeting_idle_s: float = field(default_factory=lambda: float(_env("MEETING_IDLE_S", "900")))
    extra_ports: list[int] = field(default_factory=lambda: [int(x) for x in _env("SPEECH_EXTRA_PORTS", "").split(",")
                                                            if x.strip()])
    warmup: bool = field(default_factory=lambda: _env("SPEECH_WARMUP", "1") != "0")
    # even loudness across voices (level.py): on unless SPEECH_LEVEL=0; the learned table's file (default <models>/voice-loudness.json)
    level: bool = field(default_factory=lambda: _env("SPEECH_LEVEL", "1") != "0")
    level_file: Path | None = field(default_factory=lambda: Path(_env("SPEECH_LEVEL_FILE")).expanduser() if _env("SPEECH_LEVEL_FILE") else None)
    download: bool = field(default_factory=lambda: _env("SPEECH_DOWNLOAD", "1") != "0")
    chatterbox_socket: str = field(default_factory=lambda: _env("CHATTERBOX_SOCKET", ""))
    chatterbox_first_ms: int = field(default_factory=lambda: int(_env("CHATTERBOX_FIRST_MS", "600")))
    chatterbox_fallback: dict[str, str] = field(default_factory=lambda: _pairs(
        _env("CHATTERBOX_FALLBACK", "call:kokoro,voice:pocket,batch:pocket")))
    chatterbox_fallback_voices: dict[str, str] = field(default_factory=lambda: _pairs(
        _env("CHATTERBOX_FALLBACK_VOICES", "kokoro:af_heart,pocket:alba")))
    # presets whose leads and call lines are cached as soon as the worker is up (the calls' voice when it is a preset);
    # any other voice gets them on its first use
    chatterbox_warm_voices: list[str] = field(default_factory=lambda: [
        v.strip() for v in _env("CHATTERBOX_WARM_VOICES", "").split(",") if v.strip()])
    # paths given in the environment are used as they are (no pinned download, no check): models.py
    custom: set = field(default_factory=set)

    def __post_init__(self):
        if self.stt_engine != "parakeet":
            raise SystemExit(f"STT_ENGINE must be parakeet, got {self.stt_engine}")
        names = ", ".join(ENGINES_TTS)
        if self.tts_engine not in ENGINES_TTS:
            raise SystemExit(f"TTS_ENGINE must be one of {names}, got {self.tts_engine}")
        if self.call_engine not in ENGINES_TTS:
            raise SystemExit(f"SPEECH_CALL_ENGINE must be one of {names}, got {self.call_engine}")
        m = self.models

        def path(attr: str, env: str, default: Path) -> None:
            if getattr(self, attr) is not None:
                return
            if _env(env):
                self.custom.add(attr)
                setattr(self, attr, Path(_env(env)).expanduser())
            else:
                setattr(self, attr, default)
        path("parakeet_dir", "PARAKEET_DIR", m / "parakeet-tdt-0.6b-v2-int8")
        path("turn_model", "TURN_MODEL", m / "smart-turn-v3.2-cpu.onnx")
        path("silero_model", "SILERO_MODEL", m / "silero_vad.onnx")
        path("kokoro_model", "KOKORO_MODEL", m / "kokoro-v1.0.onnx")
        path("kokoro_voices", "KOKORO_VOICES", m / "voices-v1.0.bin")
        path("titanet_model", "TITANET_MODEL", m / "nemo_en_titanet_small.onnx")
        path("segment_model", "SEGMENT_MODEL", m / "sherpa-onnx-pyannote-segmentation-3-0" / "model.onnx")
        if not self.preload:
            spec = _env("SPEECH_PRELOAD", f"{self.stt_engine},turn,silero,{self.tts_engine}")
            self.preload = [_engine(x.strip()) for x in spec.split(",") if x.strip()]
        for f in self.chatterbox_fallback.values():
            if f not in ("pocket", "kokoro"):
                raise SystemExit(f"CHATTERBOX_FALLBACK engines must be pocket or kokoro, got {f}")

    @property
    def chatterbox(self) -> bool:
        return CHATTERBOX_ADDON and ("chatterbox" in self.preload or _env("SPEECH_CHATTERBOX", "0") == "1")

    @property
    def models(self) -> Path:
        return self.root / "models"

    def default_voice(self, engine: str) -> str:
        if engine == self.tts_engine and self.tts_voice:
            return self.tts_voice
        if engine == self.call_engine and self.call_voice:
            return self.call_voice
        return {"pocket": "alba", "kokoro": "af_heart", "chatterbox": "chatterbox"}[engine]
