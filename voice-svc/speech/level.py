"""Even loudness across voices (task board, 2026-12-19, with build's spoken-replies volume control).

Measured on the maintainer's server the same day, one sentence each (integrated loudness, LUFS): Jarvis -17, Pocket's Jean -20, Alba (the default)
-20.5, Michael -22, Marius -30, Cosette -32, the Chatterbox voices -26 to -29. A 15 LU spread: switching voices meant reaching for the
volume, and a Chatterbox reply that fell back to Pocket mid-way (tts.py FallbackNeeded) jumped about 7 dB.

So each voice gets one fixed gain that brings it to the default voice's level. Fixed per voice, never per piece: a level that followed
the audio would pump between Pocket's 80 ms chunks and from sentence to sentence. The gain is learned from the voice's own output:
every job measures what its engine made (before the gain: gated RMS over 20 ms frames, so pauses do not count, and a high percentile
of the samples for the peak), and at its end the voice's entry moves towards it in dB (the first job sets it; later ones by their
share of the speech so far, at most a quarter of the way). A voice never heard has gain 1 for its first job (a whole-clip job then levels itself from its
own measurement); every later sentence uses the learned value. The table is kept in a small JSON file (SPEECH_LEVEL_FILE, default
<models>/voice-loudness.json), written at most every 5 s; a read-only folder just keeps it in memory.

Only the level changes: the gain is applied to each piece as it passes (tts.py TTSJob.float_pieces), so nothing is held back and
the first sound is as early as before. Peaks are kept under 0.95 (the gain is capped by the voice's measured peak, a soft knee
above 0.9 catches the rest). The phone path (8 kHz shaped audio, the call socket) has its own level (phone.Shaper) and is left alone.
Off: SPEECH_LEVEL=0, or "level": false on a request.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

import numpy as np

TARGET_DB = -18.5          # gated RMS dBFS (Measure.db): where Pocket's Alba, the default voice, sits (-18.4 measured), so it does not move
MAX_UP_DB, MAX_DOWN_DB = 12.0, 12.0
PEAK_CEIL = 0.95
GATE_DB = -50.0            # frames quieter than this are pauses
MIN_SPEECH_S = 0.4         # a job with less speech than this teaches nothing
MAX_WEIGHT = 0.25
SAVE_EVERY_S = 5.0


class Measure:
    """One job's raw engine output for one voice: sums over the voiced 20 ms frames, and the loudest sample percentile."""
    __slots__ = ("rate", "power", "frames", "peak", "_tail")

    def __init__(self, rate: int):
        self.rate, self.power, self.frames, self.peak, self._tail = rate, 0.0, 0, 0.0, np.zeros(0, np.float32)

    def add(self, x: np.ndarray) -> None:
        n = max(1, self.rate // 50)
        x = np.concatenate([self._tail, np.asarray(x, np.float32).reshape(-1)]) if self._tail.size else np.asarray(x, np.float32).reshape(-1)
        k = len(x) // n
        self._tail = x[k * n:].copy()
        if not k:
            return
        f = x[: k * n].reshape(k, n)
        p = np.mean(f * f, axis=1)
        v = p > 10 ** (GATE_DB / 10)
        if v.any():
            self.power += float(p[v].sum())
            self.frames += int(v.sum())
            self.peak = max(self.peak, float(np.percentile(np.abs(f[v]), 99.9)))

    @property
    def seconds(self) -> float:
        return self.frames / 50.0

    @property
    def db(self) -> float | None:
        return 10 * np.log10(self.power / self.frames) if self.frames else None


class Leveler:
    def __init__(self, path: Path | None = None, on: bool = True):
        self.path, self.on = path, on
        self.table: dict[str, dict] = {}
        self._lock = threading.Lock()
        self._saved_at = 0.0
        self._dirty = False
        if path is not None:
            try:
                raw = json.loads(path.read_text())
                self.table = {str(k): {"db": float(v["db"]), "peak": float(v.get("peak", 0.5)), "s": float(v.get("s", 1))}
                              for k, v in raw.get("voices", {}).items()}
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                self.table = {}

    @staticmethod
    def key(engine: str, voice: str | None) -> str:
        return f"{engine}:{voice or ''}"

    def known(self, key: str) -> bool:
        return key in self.table

    def gain(self, key: str) -> float:
        e = self.table.get(key) if self.on else None
        if not e:
            return 1.0
        return self.gain_for(e["db"], e["peak"])

    @staticmethod
    def gain_for(db: float, peak: float) -> float:
        g = 10 ** (min(MAX_UP_DB, max(-MAX_DOWN_DB, TARGET_DB - db)) / 20)
        if peak > 0:
            g = min(g, max(1.0, PEAK_CEIL / peak))   # never above the ceiling, but never turned down for its peak alone
        return g

    def learn(self, key: str, m: Measure) -> None:
        if not self.on or m.seconds < MIN_SPEECH_S or m.db is None:
            return
        with self._lock:
            e = self.table.get(key)
            if e is None:
                self.table[key] = {"db": round(m.db, 2), "peak": round(m.peak, 4), "s": round(m.seconds, 1)}
            else:
                w = min(MAX_WEIGHT, m.seconds / (e["s"] + m.seconds))
                e["db"] = round((1 - w) * e["db"] + w * m.db, 2)   # in dB: a loud sentence does not outweigh a quiet one
                e["peak"] = round(max(m.peak, (1 - w) * e["peak"] + w * m.peak), 4)   # a new loud peak counts at once
                e["s"] = round(min(e["s"] + m.seconds, 3600.0), 1)
            self._dirty = True
        self.save()

    def save(self, force: bool = False) -> None:
        if self.path is None or not self._dirty or (not force and time.monotonic() - self._saved_at < SAVE_EVERY_S):
            return
        with self._lock:
            body = json.dumps({"target_db": TARGET_DB, "voices": self.table}, indent=1, sort_keys=True)
            self._dirty, self._saved_at = False, time.monotonic()
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(f"{self.path.name}.{os.getpid()}.tmp")
            tmp.write_text(body)
            os.replace(tmp, self.path)
        except OSError:
            pass                    # a read-only folder: the table lives in memory until the next start

    def status(self) -> dict:
        return {"on": self.on, "target_db": TARGET_DB,
                "voices": {k: {"db": v["db"], "gain_db": round(20 * np.log10(self.gain(k)), 1), "s": v["s"]}
                           for k, v in sorted(self.table.items())}}


def apply(x: np.ndarray, g: float) -> np.ndarray:
    """The gain, then a soft knee above 0.9 so a peak the estimate missed is rounded off, not clipped."""
    if g == 1.0:
        return x
    y = x * np.float32(g)
    a = np.abs(y)
    if a.size and float(a.max()) > 0.9:
        y = np.where(a > 0.9, np.sign(y) * (0.9 + 0.1 * np.tanh((a - 0.9) / 0.1)), y)
    return y.astype(np.float32, copy=False)


_LEVELER: Leveler | None = None


def configure(path: Path | None, on: bool = True) -> Leveler:
    global _LEVELER
    _LEVELER = Leveler(path, on)
    return _LEVELER


def leveler() -> Leveler:
    global _LEVELER
    if _LEVELER is None:
        _LEVELER = Leveler(None, os.environ.get("SPEECH_LEVEL", "1") != "0")
    return _LEVELER
