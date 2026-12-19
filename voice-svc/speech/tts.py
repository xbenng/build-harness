"""One TTS job: an engine's pieces, produced in a pool thread, converted to the requested rate/format as they arrive.

The engine slot is held until the producer thread has really ended, so a cut (client gone, `cancel`, `stop`) frees
the engine only once it has stopped working, as voice-svc's stream does with its lock.

Fallback (the local Chatterbox add-on, addons/chatterbox.py): a job may carry a `fallback` (engine, pool, voice). When the primary
engine raises `FallbackNeeded` (before its first piece, or with the unspoken `rest` if it fails mid-request), the job
takes a slot of the fallback's pool and speaks the text (or the rest) with it; `stats.engine` / `stats.fallback` say
what happened. The fallback must share the primary's sample rate (Kokoro, Pocket and Chatterbox are all 24 kHz;
anything else is resampled).
"""
from __future__ import annotations

import asyncio
import threading
import time
from dataclasses import dataclass, field
from typing import AsyncIterator

import numpy as np

from . import level as L
from .audio import OutStream, StreamTempo, resample
from .engines import TTSEngine
from .sched import Pool


class FallbackNeeded(Exception):
    """Raised by a primary engine before (or, rarely, in the middle of) a request: speak `rest` (None = the whole
    text) with the fallback engine."""

    def __init__(self, reason: str, rest: str | None = None):
        super().__init__(reason)
        self.reason, self.rest = reason, rest


@dataclass
class TTSRequest:
    text: str
    voice: str
    speed: float = 1.0
    prio: int = 1
    rate: int | None = None        # None = the engine's own rate
    fmt: str = "pcm16"             # pcm16 | mulaw (streamed); whole jobs also mp3 | wav (encoded by the caller)
    shape: bool = False
    align: bool = False            # whole 20 ms μ-law frames (the phone contract)
    session: object | None = None  # the add-on's chatterbox.Session: the play clock and engine choice of this turn
    whole: bool = False            # a whole-clip request (POST /tts): a more lenient first-piece deadline
    knobs: dict | None = None      # Chatterbox sampling values (the add-on's KNOBS); other engines ignore them
    call: bool = False             # on the call socket (WS /tts): never a private (cloned) voice, whatever the priority
    level: bool = True             # even loudness across voices (level.py); never on the phone path (shape / call)


@dataclass
class TTSStats:
    wait_ms: int = 0
    first_ms: int | None = None    # from job start (incl. the wait for a slot) to the first output bytes
    synth_ms: int = 0              # until the engine finished
    samples: int = 0               # engine samples before any tempo change (voice-svc's X-Audio-Seconds)
    cancelled: bool = False
    error: str | None = None
    engine: str = ""               # the engine that spoke it (the fallback's name after a fallback)
    fallback: str | None = None    # why the primary engine was not (or not fully) used
    extra: dict = field(default_factory=dict)


class TTSJob:
    def __init__(self, engine: TTSEngine, pool: Pool, req: TTSRequest, fallback: tuple | None = None):
        self.engine, self.pool, self.req = engine, pool, req
        self.fallback = fallback        # (engine, pool, voice) or None
        self.stop = threading.Event()
        self.stats = TTSStats(engine=engine.name)
        self.rate = req.rate or engine.sample_rate
        self.fresh_gain: float | None = None   # a voice heard for the first time in this job: the gain learned from it (whole())

    def cancel(self) -> None:
        self.stop.set()
        self.stats.cancelled = True

    async def _run(self, engine, pool: Pool, text: str, voice: str, speed: float, primary: bool, t0: float):
        """One engine's pieces (float32 at its rate, gap ms), produced in a thread of its pool."""
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue()
        slot = await pool.acquire(self.req.prio)
        if primary:
            self.stats.wait_ms = int(slot.t_wait * 1000)
        put = lambda x: loop.call_soon_threadsafe(q.put_nowait, x)  # noqa: E731
        fb: list = []

        def produce():
            try:
                it = (engine.stream_req(text, voice, speed, self.stop, self.req) if hasattr(engine, "stream_req")
                      else engine.stream(text, voice, speed, self.stop))
                for samples, gap in it:
                    if self.stop.is_set():
                        break
                    self.stats.samples += len(samples)
                    put((samples, gap))
            except FallbackNeeded as e:
                fb.append(e)
            except Exception as e:  # noqa: BLE001
                self.stats.error = f"{type(e).__name__}: {e}"
            finally:
                self.stats.synth_ms = int((time.monotonic() - t0) * 1000)
                put(None)
        try:
            pool.submit(slot, produce)
        except BaseException:
            slot.release()
            raise
        sess = self.req.session
        tempo = 1.0 if engine.native_speed else max(self.req.speed, 0.5)
        done = False
        try:
            while (item := await q.get()) is not None:
                if sess is not None:
                    sess.on_audio((len(item[0]) / engine.sample_rate + item[1] / 1000) / tempo)
                yield item
            done = True
        finally:
            if not done:
                self.stop.set()      # the consumer went away: the thread stops at its next piece
        if fb:
            raise fb[0]

    async def float_pieces(self) -> AsyncIterator[tuple[np.ndarray, int]]:
        """Raw engine output (float32 at engine.sample_rate, gap ms), no tempo. Used by whole-clip jobs."""
        t0 = time.monotonic()
        r = self.req
        lv = L.leveler() if (r.level and not r.shape and not r.call) else None
        try:
            try:
                async for item in self._leveled(lv, self.engine, r.voice,
                                                self._run(self.engine, self.pool, r.text, r.voice, r.speed, True, t0)):
                    yield item
                return
            except FallbackNeeded as e:
                if self.fallback is None or self.stop.is_set():
                    self.stats.error = f"{self.engine.name} unavailable ({e.reason}) and no fallback"
                    return
                fe, fpool, fvoice = self.fallback
                text = e.rest or r.text
                self.stats.fallback, self.stats.engine = e.reason, fe.name
                print(f"speech: {self.engine.name} -> {fe.name} ({e.reason}): {text[:60]!r}", flush=True)
            # the fallback speaks it; a non-native-speed primary gets its tempo afterwards, so no speed here then
            speed = r.speed if (self.engine.native_speed and fe.native_speed) else 1.0
            async for samples, gap in self._leveled(lv, fe, fvoice, self._run(fe, fpool, text, fvoice, speed, False, t0)):
                if fe.sample_rate != self.engine.sample_rate:
                    samples = resample(samples, fe.sample_rate, self.engine.sample_rate)
                yield samples, gap
        finally:
            self.stop.set()      # the thread stops at its next piece; the slot follows when it has

    async def _leveled(self, lv, engine, voice, pieces):
        """One engine's pieces at its voice's fixed gain (level.py), measured raw for the table as they pass; the voice's entry is
        updated when the run ends, also after a cut (what was made still counts)."""
        if lv is None:
            async for item in pieces:
                yield item
            return
        key = lv.key(engine.name, voice)
        known, g, m = lv.known(key), lv.gain(key), L.Measure(engine.sample_rate)
        try:
            async for samples, gap in pieces:
                m.add(samples)
                yield L.apply(samples, g), gap
        finally:
            lv.learn(key, m)
            if not known and lv.known(key) and engine is self.engine:
                self.fresh_gain = lv.gain(key)

    async def chunks(self) -> AsyncIterator[bytes]:
        """Streamed output bytes in the requested rate/format (tempo applied by a streaming ffmpeg when the engine
        has no speed control, as voice-svc does)."""
        r = self.req
        t0 = time.monotonic()
        tempo = (not self.engine.native_speed) and abs(r.speed - 1.0) > 0.01
        out = OutStream(self.engine.sample_rate, self.rate, r.fmt, shape=r.shape, align=r.align)
        if not tempo:
            async for samples, gap in self.float_pieces():
                b = out.push(samples)
                if gap:
                    b += out.silence(gap)
                if b:
                    if self.stats.first_ms is None:
                        self.stats.first_ms = int((time.monotonic() - t0) * 1000)
                    yield b
            if self.stats.error is None and not self.stats.cancelled:
                tail = out.flush()
                if tail:
                    yield tail
            return
        # with a tempo change: engine -> ffmpeg atempo (s16le) -> OutStream
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue()
        sr = self.engine.sample_rate
        ff = StreamTempo(sr, r.speed, lambda b: loop.call_soon_threadsafe(q.put_nowait, b))

        async def feed():
            try:
                async for samples, gap in self.float_pieces():
                    x = samples if not gap else np.concatenate([samples, np.zeros(sr * gap // 1000, np.float32)])
                    b = (np.clip(x, -1, 1) * 32767.0).astype("<i2").tobytes()
                    if not await asyncio.to_thread(ff.write, b):
                        break
            finally:
                await asyncio.to_thread(ff.close, self.stop.is_set() and self.stats.cancelled)
                q.put_nowait(None)
        feeder = asyncio.create_task(feed())
        odd = b""
        try:
            while (b := await q.get()) is not None:
                b = odd + b
                n = len(b) - len(b) % 2
                odd = b[n:]
                y = out.push(np.frombuffer(b[:n], "<i2").astype(np.float32) / 32768.0)
                if y:
                    if self.stats.first_ms is None:
                        self.stats.first_ms = int((time.monotonic() - t0) * 1000)
                    yield y
            if self.stats.error is None and not self.stats.cancelled:
                tail = out.flush()
                if tail:
                    yield tail
        finally:
            self.stop.set()
            if not feeder.done():
                self.stats.cancelled = True
                feeder.cancel()

    async def whole(self) -> np.ndarray:
        """All engine samples (gaps included as silence) at engine.sample_rate, before any tempo change."""
        parts: list[np.ndarray] = []
        sr = self.engine.sample_rate
        async for samples, gap in self.float_pieces():
            parts.append(samples)
            if gap:
                parts.append(np.zeros(sr * gap // 1000, np.float32))
        if self.stats.error:
            raise RuntimeError(self.stats.error)
        x = np.concatenate(parts) if parts else np.zeros(0, np.float32)
        if self.fresh_gain is not None and not self.stats.fallback:   # a voice never heard before: level this clip from itself too
            x = L.apply(x, self.fresh_gain)
        return x
