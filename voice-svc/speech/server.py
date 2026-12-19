"""build's speech service: `python -m speech` from voice-svc/ (default 127.0.0.1:8110; the image listens on 0.0.0.0).

One process for all local speech: build's voice mode, and voice-core's calls too where that runs (the TTS contract of
voice-core's docs/CONTRACT.md, plus streaming STT). It came from voice-core's app/speech on 2026-12-16 ("move into
build-harness": one copy, built into every release, so packaged voice is live's voice). Endpoints:

voice-svc-compatible (same request/response formats, headers, status codes and edge cases as the old voice-svc):
  GET  /health            {ok, tts_engine, stt_engine, stt_model, voice, voices, turn_model, version}
  POST /stt               raw audio -> {text, audio_s, ms}
  POST /turn              raw audio -> {turn, ms}
  POST /tts               {text, voice?, speed?, format? mp3|wav} -> audio/mpeg | audio/wav
  POST /tts/stream        {text, voice?, speed?} -> raw PCM16 LE mono at X-Sample-Rate, as it is made
Extensions (all optional; without them the endpoints behave exactly like voice-svc):
  - TTS bodies: `engine` (pocket|kokoro, chatterbox with the local add-on), `rate` (8000|16000|24000), `priority` (call|voice|batch),
    `shape` (telephone band-limit + level, default on for 8 kHz μ-law); POST /tts `format` also pcm16 | mulaw
    (μ-law answers `audio/basic`, voice-core's phrase cache), POST /tts/stream `format` pcm16 | mulaw.
  - `?priority=` on /stt and /turn.
New:
  WS   /tts               the phone TTS contract (CONTRACT.md): {text, voice?, id, engine?, speed?, format?, rate?,
                          priority?} -> binary 8 kHz μ-law (20 ms frames) then {id, done, ms|cancelled|error}
  WS   /stt/stream        audio in (8/16 kHz PCM16 or μ-law) -> turn events out (CONTRACT.md "Speech service")
  POST /utt               meeting mode: {text, emb, dur, ms, parts?} (speech/meeting.py; build's MEETING_SVC)
  POST /cluster           meeting mode: {embs, threshold?, n?} -> {labels}
  GET  /status            pools, loaded engines, RSS
  POST /warm              {"engines": [...]} load engines now (e.g. while a phone rings)

Concurrency: a worker pool per engine with priority classes (sched.py) instead of voice-svc's one lock per kind.
Engines load lazily unless listed in SPEECH_PRELOAD (settings.py).

Chatterbox (GPU; the local add-on in addons/, never shipped): chosen by `engine: chatterbox` or by the voice name `chatterbox` (so build's voice
picker selects it with no change on build's side: /health lists it among the voices). Every Chatterbox request carries a
fallback engine (Kokoro for the `call` priority, Pocket otherwise: CHATTERBOX_FALLBACK) used when Chatterbox cannot
make the first audio in time; WS /tts's done frame then says `engine` and `fallback`, POST /tts the headers
`X-TTS-Engine` / `X-TTS-Fallback`.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from fastapi import FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from . import addon
from . import audio as A
from . import level as LV
from . import meeting as MT
from . import models as MD
from .engines import TTSEngine, UnknownVoice, build, kokoro_voice_names, new_silero
from .sched import Pool, parse_priority
from .settings import ALIASES, ENGINES_TTS, MAX_AUDIO_BYTES, MAX_TTS_CHARS, POCKET_VOICES, Settings
from .stream import LocalParams, TurnStream
from .tts import TTSJob, TTSRequest

CB, CV, CBR = addon.modules()      # the local Chatterbox add-on, or Nones
VERSION = os.environ.get("VOICE_VERSION", "dev")    # the image's release version (build arg), "dev" from a tree


def rss_mb() -> dict:
    d = {}
    try:
        for line in open("/proc/self/status"):
            k, _, v = line.partition(":")
            if k in ("VmRSS", "VmHWM"):
                d[k] = int(v.split()[0]) // 1024
    except OSError:
        pass
    return {"rss_mb": d.get("VmRSS"), "peak_mb": d.get("VmHWM")}


class EngineUnavailable(Exception):
    pass


class Speech:
    """Loaded engines, their pools and loaders."""

    def __init__(self, s: Settings, engines: dict | None = None):
        self.s = s
        self.engines: dict = dict(engines or {})
        self.failed: dict[str, str] = {}
        self.load_s: dict[str, float] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self.pools = {n: Pool(n, s.slots.get(n, 2)) for n in (*ENGINES_TTS, "stt")}
        self.turn_exec = ThreadPoolExecutor(max_workers=4, thread_name_prefix="turn")
        self.loop_vad_s = 0.0
        self.meeting = MT.MeetingModels(s, s.meeting_idle_s)   # meeting mode's TitaNet + segmentation (loaded on first /utt)
        # build voice's sentences (HTTP) share a Chatterbox session per voice
        self.http_sessions = CB.Sessions() if CB is not None else None
        self._cv_index = CV.Index() if CV is not None else None

    def loaded(self, name: str) -> bool:
        return name in self.engines

    async def get(self, name: str):
        name = ALIASES.get(name, name)
        if name in self.engines:
            return self.engines[name]
        lock = self._locks.setdefault(name, asyncio.Lock())
        async with lock:
            if name in self.engines:
                return self.engines[name]
            t0 = time.monotonic()
            try:
                eng = await asyncio.to_thread(build, name, self.s)
                if self.s.warmup and hasattr(eng, "warm"):
                    await asyncio.to_thread(eng.warm)
            except Exception as e:  # noqa: BLE001
                self.failed[name] = f"{type(e).__name__}: {e}"
                print(f"speech: {name} not loaded ({self.failed[name]})", flush=True)
                raise EngineUnavailable(f"{name} not available: {self.failed[name]}") from e
            self.failed.pop(name, None)
            self.load_s[name] = round(time.monotonic() - t0, 2)
            print(f"speech: {name} loaded in {self.load_s[name]} s", flush=True)
            self.engines[name] = eng
            return eng

    async def stt_engine(self):
        return await self.get(self.s.stt_engine)

    def stt_pool(self) -> Pool:
        return self.pools["stt"]

    async def run_turn(self, fn, *args):
        return await asyncio.get_running_loop().run_in_executor(self.turn_exec, fn, *args)

    def chatterbox_voices(self) -> list[str]:
        """The built-in voice and every preset (index.json; the engine's own index once it is loaded)."""
        if CV is None:
            return []
        eng = self.engines.get("chatterbox")
        idx = getattr(eng, "index", None) or self._cv_index
        return idx.names()

    def voices(self) -> list[str]:
        extra = self.chatterbox_voices() if self.s.chatterbox and self.s.tts_engine != "chatterbox" else []
        return self._voices() + extra

    def _voices(self) -> list[str]:
        e = self.s.tts_engine
        if e == "pocket":
            return POCKET_VOICES
        if e == "chatterbox":
            return self.chatterbox_voices()
        if e in self.engines:
            return self.engines[e].voices()
        return kokoro_voice_names(self.s.kokoro_voices)

    def route(self, engine: str | None, voice: str | None, default: str) -> str:
        """The engine for a request: `engine` if given, else the voice's owner (`chatterbox`), else the default."""
        if engine:
            return ALIASES.get(engine, engine)
        if CV is not None and CV.is_chatterbox(voice):
            return "chatterbox"
        return default

    async def fallback(self, name: str, prio: int, voice: str | None):
        """(engine, pool, voice) to fall back on for a Chatterbox request, or None (not Chatterbox, or not loadable)."""
        if name != "chatterbox":
            return None
        fb = self.s.chatterbox_fallback.get({0: "call", 1: "voice"}.get(prio, "batch"), "pocket")
        try:
            eng = await self.get(fb)
        except EngineUnavailable:
            return None
        v = voice if voice in eng.voices() else (self.s.chatterbox_fallback_voices.get(fb) or eng.default_voice)
        return eng, self.pools[fb], eng.resolve(v, lenient=True)

    def close(self):
        for e in self.engines.values():
            if hasattr(e, "close"):
                e.close()
        for p in self.pools.values():
            p.executor.shutdown(wait=False, cancel_futures=True)
        self.turn_exec.shutdown(wait=False, cancel_futures=True)


# ------------------------------------------------------------------------------------------------ request models
class TtsReq(BaseModel):
    text: str
    voice: str | None = None
    speed: float = 1.0
    format: str = "mp3"
    engine: str | None = None
    rate: int | None = None
    priority: str | int | None = None
    shape: bool | None = None
    knobs: dict | None = None      # Chatterbox sampling values (chatterbox_voices.KNOBS); ignored by other engines
    level: bool = True             # even loudness across voices (level.py); false: the engine's own level


class TtsStreamReq(BaseModel):
    text: str
    voice: str | None = None
    speed: float = 1.0
    format: str | None = None
    engine: str | None = None
    rate: int | None = None
    priority: str | int | None = None
    shape: bool | None = None
    knobs: dict | None = None      # Chatterbox sampling values (chatterbox_voices.KNOBS); ignored by other engines
    level: bool = True             # even loudness across voices (level.py); false: the engine's own level


def _engine_name(e: str | None, default: str) -> str:
    if e is None or e == "":
        return default
    e = ALIASES.get(e, e)
    if e not in ENGINES_TTS:
        raise HTTPException(400, f"engine must be {' or '.join(ENGINES_TTS)}")
    return e


def _rate(r: int | None) -> int | None:
    if r is None:
        return None
    if r not in A.RATES:
        raise HTTPException(400, "rate must be 8000, 16000 or 24000")
    return r


def _prio(p, default: str) -> int:
    try:
        return parse_priority(p, default)
    except ValueError as e:
        raise HTTPException(400, str(e))


def _text(t: str) -> str:
    text = t.strip()
    if not text:
        raise HTTPException(400, "empty text")
    if len(text) > MAX_TTS_CHARS:
        raise HTTPException(413, "text too long; send one sentence or paragraph at a time")
    return text


async def _tts_engine(sp: Speech, name: str) -> TTSEngine:
    try:
        return await sp.get(name)
    except EngineUnavailable as e:
        raise HTTPException(503, str(e))


def _voice(eng: TTSEngine, voice: str | None) -> str:
    try:
        return eng.resolve(voice, lenient=False)
    except UnknownVoice as e:
        raise HTTPException(400, str(e))


async def _body(req: Request) -> bytes:
    data = await req.body()
    if not data:
        raise HTTPException(400, "empty body")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "audio too large")
    return data


async def _decode(data: bytes) -> np.ndarray:
    try:
        return await asyncio.to_thread(A.decode, data)
    except A.DecodeError as e:
        raise HTTPException(400, str(e))


def create_app(settings: Settings | None = None, engines: dict | None = None) -> FastAPI:
    s = settings or Settings()

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        sp = app.state.speech = Speech(s, engines)
        LV.configure(s.level_file or s.models / "voice-loudness.json", s.level)
        for name in s.preload:
            if name in sp.engines or name == "none":
                continue
            try:
                await sp.get(name)
            except EngineUnavailable:
                pass            # logged; /health and /status show it
        cbx, stt = sp.engines.get("chatterbox"), sp.engines.get(s.stt_engine)
        if cbx is not None and stt is not None and hasattr(cbx, "verifier"):
            words_match = CB.words_match

            def verify(text, audio, _stt=stt):
                return words_match(text, _stt.transcribe_short(A.resample(audio, 24000, 16000)))
            verify.transcribe = lambda audio, _stt=stt: _stt.transcribe_short(A.resample(audio, 24000, 16000))
            cbx.verifier = verify       # the cached phrases are heard once by our STT (chatterbox.py _phrase_ok)
        print(f"speech: ready on {s.host}:{s.port} ({', '.join(sp.engines) or 'nothing preloaded'}; "
              f"rss {rss_mb()['rss_mb']} MB)", flush=True)
        yield
        LV.leveler().save(force=True)
        sp.close()

    app = FastAPI(title="build-voice", lifespan=lifespan)

    def S(request_or_ws) -> Speech:
        return request_or_ws.app.state.speech

    # ---------------------------------------------------------------------------------------- voice-svc endpoints
    @app.get("/health")
    def health(request: Request):
        sp = S(request)
        stt = sp.engines.get(s.stt_engine)
        stt_model = stt.model_name if stt is not None else s.parakeet_dir.name
        turn = sp.engines.get("turn")
        return {"ok": True, "tts_engine": s.tts_engine, "stt_engine": s.stt_engine, "stt_model": stt_model,
                "voice": s.default_voice(s.tts_engine), "voices": sp.voices(),
                "turn_model": turn.model_name if turn is not None else None, "version": VERSION}

    @app.post("/stt")
    async def stt(req: Request):
        sp = S(req)
        prio = _prio(req.query_params.get("priority"), "voice")
        data = await _body(req)
        t = time.time()
        audio = await _decode(data)
        try:
            eng = await sp.stt_engine()
        except EngineUnavailable as e:
            raise HTTPException(503, str(e))
        text = await sp.stt_pool().run(prio, eng.transcribe, audio)
        return {"text": text, "audio_s": round(len(audio) / 16000, 2), "ms": int((time.time() - t) * 1000)}

    @app.post("/turn")
    async def turn(req: Request):
        """End-of-turn check: {turn: 0..1, ms}. No pool: the model is small (~25 ms) and has its own two threads."""
        sp = S(req)
        try:
            ts = await sp.get("turn")
        except EngineUnavailable:
            raise HTTPException(503, "Smart Turn model not loaded")
        data = await _body(req)
        t = time.time()
        audio = await _decode(data)
        p = await sp.run_turn(ts.prob, audio)
        if p is None:
            raise HTTPException(400, "clip too short")
        return {"turn": p, "ms": int((time.time() - t) * 1000)}

    @app.post("/tts")
    async def tts(r: TtsReq, request: Request):
        sp = S(request)
        text = _text(r.text)
        name = _engine_name(sp.route(r.engine, r.voice, s.tts_engine), s.tts_engine)
        rate = _rate(r.rate)
        prio = _prio(r.priority, "voice")
        eng = await _tts_engine(sp, name)
        voice = _voice(eng, r.voice)           # voice-svc's order: text, voice, then format
        if r.format not in A.WHOLE_FORMATS:
            raise HTTPException(400, "format must be mp3 or wav")
        t = time.time()
        speed = min(max(r.speed, 0.5), 2.0)
        # Kokoro and Piper apply speed themselves; Pocket cannot, so it is a pitch-preserving tempo change afterwards
        fb = await sp.fallback(name, prio, r.voice)
        sess = sp.http_sessions.get(("http", voice, prio)) if name == "chatterbox" else None
        job = TTSJob(eng, sp.pools[name], TTSRequest(text, voice, speed if eng.native_speed else 1.0, prio,
                                                     session=sess, whole=True, knobs=r.knobs, level=r.level), fallback=fb)
        try:
            samples = await job.whole()
        except RuntimeError as e:
            raise HTTPException(500, f"synthesis failed: {e}")
        sr = eng.sample_rate
        synth_ms = int((time.time() - t) * 1000)
        tempo = 1.0 if eng.native_speed else speed
        headers = {"X-Audio-Seconds": f"{len(samples) / sr:.2f}", "X-Synth-Ms": str(synth_ms)}
        if name == "chatterbox":
            headers["X-TTS-Engine"] = job.stats.engine
            if job.stats.fallback:
                headers["X-TTS-Fallback"] = job.stats.fallback[:200]
        try:
            if r.format in ("mp3", "wav"):
                x = A.resample(samples, sr, rate) if rate else samples
                body, ctype = await asyncio.to_thread(A.encode_whole, x, rate or sr, r.format, tempo)
            else:
                out_rate = rate or sr
                shape = r.shape if r.shape is not None else (r.format == "mulaw" and out_rate == 8000)
                x = await asyncio.to_thread(A.tempo_whole, samples, sr, tempo)
                body = await asyncio.to_thread(A.convert_whole, x, sr, out_rate, r.format, shape)
                ctype = "audio/basic" if r.format == "mulaw" else "application/octet-stream"
                headers["X-Sample-Rate"] = str(out_rate)
        except A.EncodeError as e:
            raise HTTPException(500, str(e))
        return Response(body, media_type=ctype, headers=headers)

    @app.post("/tts/stream")
    async def tts_stream(r: TtsStreamReq, req: Request):
        sp = S(req)
        text = _text(r.text)
        name = _engine_name(sp.route(r.engine, r.voice, s.tts_engine), s.tts_engine)
        rate = _rate(r.rate)
        prio = _prio(r.priority, "voice")
        fmt = r.format if r.format in A.STREAM_FORMATS else "pcm16"   # voice-svc ignored `format` here
        eng = await _tts_engine(sp, name)
        voice = _voice(eng, r.voice)
        speed = min(max(r.speed, 0.5), 2.0)
        out_rate = rate or eng.sample_rate
        shape = r.shape if r.shape is not None else (fmt == "mulaw" and out_rate == 8000)
        fb = await sp.fallback(name, prio, r.voice)
        sess = sp.http_sessions.get(("http", voice, prio)) if name == "chatterbox" else None
        job = TTSJob(eng, sp.pools[name], TTSRequest(text, voice, speed, prio, out_rate, fmt, shape, session=sess,
                                                     knobs=r.knobs, level=r.level), fallback=fb)

        async def body():
            async def watch():  # a send into a closed socket does not fail at once: notice the client going (a cut)
                while not job.stats.cancelled:
                    if await req.is_disconnected():
                        job.cancel()
                        break
                    await asyncio.sleep(0.03)
            watcher = asyncio.create_task(watch())
            gen = job.chunks()
            completed = False
            try:
                async for b in gen:
                    if job.stats.cancelled:
                        break
                    yield b
                completed = not job.stats.cancelled
            finally:
                if not completed:
                    job.cancel()        # a cut: the engine stops at its next chunk, ffmpeg is killed
                watcher.cancel()
                await gen.aclose()
                if job.stats.error:
                    print(f"speech: tts stream failed ({job.stats.error})", flush=True)

        ctype = "audio/basic" if fmt == "mulaw" else "application/octet-stream"
        return StreamingResponse(body(), media_type=ctype, headers={"X-Sample-Rate": str(out_rate)})

    # ------------------------------------------------------------------------------------------- new endpoints
    # ------------------------------------------------------------------------------------------------- meeting mode
    @app.post("/utt")
    async def utt(req: Request):
        """One meeting utterance: Parakeet words + TitaNet fingerprint + parts by voice (speech/meeting.py). `?prompt=`
        (a spelling list for Whisper in the old meeting-svc) is accepted and not used. Priority batch by default, so a
        voice reply always keeps an STT slot."""
        if not s.meeting:
            raise HTTPException(404, "meeting mode is off (SPEECH_MEETING=0)")
        sp = S(req)
        prio = _prio(req.query_params.get("priority"), "batch")
        audio = await _decode(await _body(req))
        try:
            asr = await sp.stt_engine()
        except EngineUnavailable as e:
            raise HTTPException(503, str(e))
        try:
            return await sp.stt_pool().run(prio, MT.utterance, asr, sp.meeting, audio)
        except MD.ModelError as e:
            raise HTTPException(503, f"meeting models not available: {e}")

    @app.post("/cluster")
    async def cluster(req: Request):
        if not s.meeting:
            raise HTTPException(404, "meeting mode is off (SPEECH_MEETING=0)")
        try:
            j = await req.json()
            embs = j.get("embs") or []
            thr, n = float(j.get("threshold") or 0.5), int(j.get("n") or 0)
        except Exception:
            raise HTTPException(400, 'body must be JSON {"embs": [[...], ...], "threshold"?, "n"?}')
        try:
            labels = await asyncio.to_thread(MT.cluster, embs, thr, n)
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"labels": labels}

    @app.get("/status")
    def status(request: Request):
        sp = S(request)
        return {"ok": True, "version": VERSION, **rss_mb(), "loaded": {k: sp.load_s.get(k) for k in sp.engines},
                "failed": sp.failed, "preload": s.preload,
                "meeting": {"on": s.meeting, "loaded": sp.meeting.loaded},
                "pools": {k: p.status() for k, p in sp.pools.items()},
                "level": LV.leveler().status(),
                "defaults": {"tts_engine": s.tts_engine, "call_engine": s.call_engine,
                             "call_voice": s.default_voice(s.call_engine), "stt_engine": s.stt_engine},
                **({"chatterbox": sp.engines["chatterbox"].status()} if "chatterbox" in sp.engines else {})}

    @app.post("/warm")
    async def warm(request: Request):
        sp = S(request)
        try:
            names = (await request.json()).get("engines") or []
        except Exception:
            raise HTTPException(400, 'body must be JSON {"engines": [...]}')
        out = {}
        for n in names:
            try:
                await sp.get(str(n))
                out[n] = {"ok": True, "load_s": sp.load_s.get(ALIASES.get(n, n), 0)}
            except EngineUnavailable as e:
                out[n] = {"ok": False, "error": str(e)}
            except ValueError as e:
                out[n] = {"ok": False, "error": str(e)}
        return {"engines": out, **rss_mb()}

    if CBR is not None:     # GET/POST /voices/chatterbox, DELETE /voices/chatterbox/{slug} (404 unless it is on)
        CBR.register(app, S, s, _body, EngineUnavailable)

    @app.websocket("/tts")
    async def ws_tts(ws: WebSocket):
        """CONTRACT.md "Speech service": requests answered in order; {"cancel": id} drops one."""
        await ws.accept()
        sp = S(ws)
        queue: asyncio.Queue = asyncio.Queue()
        cancelled: set[str] = set()
        active: dict = {"id": None, "job": None}
        session = CB.Session() if CB is not None else None   # this socket's turn: Chatterbox's play clock and voice choice

        async def send_done(rid: str, **kw):
            await ws.send_text(json.dumps({"id": rid, "done": True, **kw}))

        async def one(req: dict) -> None:
            rid = str(req.get("id", ""))
            t0 = time.perf_counter()
            text = " ".join(str(req.get("text", "")).split())
            if not text:
                await send_done(rid, ms={"first_audio": 0, "total": 0})
                return
            name = sp.route(req.get("engine"), req.get("voice"), s.call_engine)
            if name not in ENGINES_TTS:
                await send_done(rid, error=f"unknown engine {name}")
                return
            fmt = req.get("format") or "mulaw"
            rate = int(req.get("rate") or 8000)
            if fmt not in A.STREAM_FORMATS or rate not in A.RATES:
                await send_done(rid, error="format must be mulaw or pcm16, rate 8000, 16000 or 24000")
                return
            try:
                prio = parse_priority(req.get("priority"), "call")
                eng = await sp.get(name)
            except (ValueError, EngineUnavailable) as e:
                await send_done(rid, error=str(e))
                return
            voice = eng.resolve(req.get("voice"), lenient=True)
            speed = min(max(float(req.get("speed") or 1.0), 0.5), 2.0)
            shape = bool(req["shape"]) if req.get("shape") is not None else rate == 8000
            fb = await sp.fallback(name, prio, req.get("voice"))
            job = TTSJob(eng, sp.pools[name], TTSRequest(text, voice, speed, prio, rate, fmt, shape,
                                                         align=(fmt == "mulaw"),
                                                         session=session if name == "chatterbox" else None,
                                                         knobs=req.get("knobs") if isinstance(req.get("knobs"), dict)
                                                         else None, call=True),
                         fallback=fb)
            active["job"] = job
            if rid in cancelled:
                job.cancel()
            first = None
            gen = job.chunks()
            try:
                async for chunk in gen:
                    if rid in cancelled:
                        job.cancel()
                        break
                    if first is None:
                        first = int((time.perf_counter() - t0) * 1000)
                    await ws.send_bytes(chunk)
            finally:
                await gen.aclose()
                active["job"] = None
            if rid in cancelled:
                cancelled.discard(rid)
                await send_done(rid, cancelled=True)
                return
            if job.stats.error:
                await send_done(rid, error=job.stats.error)
                return
            total = int((time.perf_counter() - t0) * 1000)
            extra = {"engine": job.stats.engine, **({"fallback": job.stats.fallback} if job.stats.fallback else {})} \
                if name == "chatterbox" else {}
            await send_done(rid, ms={"first_audio": first if first is not None else total, "total": total,
                                     "wait": job.stats.wait_ms}, **extra)

        async def worker():
            while True:
                req = await queue.get()
                if req is None:
                    return
                rid = str(req.get("id", ""))
                if rid in cancelled:
                    cancelled.discard(rid)
                    await send_done(rid, cancelled=True)
                    continue
                active["id"] = rid
                try:
                    await one(req)
                except Exception as e:      # closed socket or an engine failure
                    with contextlib.suppress(Exception):
                        await send_done(rid, error=str(e))
                finally:
                    active["id"] = None

        w = asyncio.create_task(worker())
        try:
            while True:
                msg = json.loads(await ws.receive_text())
                if "cancel" in msg:
                    cid = str(msg["cancel"])
                    cancelled.add(cid)
                    if active["id"] == cid and active["job"] is not None:
                        active["job"].cancel()      # stops the engine at its next chunk
                elif "text" in msg:
                    await queue.put(msg)
        except (WebSocketDisconnect, json.JSONDecodeError, RuntimeError, KeyError):
            pass
        finally:
            if active["job"] is not None:
                active["job"].cancel()
            if active["id"] is not None:
                cancelled.add(active["id"])
            await queue.put(None)
            try:
                await asyncio.wait_for(w, 5)
            except Exception:  # noqa: BLE001
                w.cancel()

    @app.websocket("/stt/stream")
    async def ws_stt(ws: WebSocket):
        """Audio in, turn events out. Query: rate=8000|16000, encoding=pcm16|mulaw, priority=call|voice|batch,
        eager=1|0. An optional first text frame {"params": {...LocalParams}, "eager": bool} overrides thresholds.
        Text frames from the client: {"type":"flush"} ends the utterance now, {"type":"stats"} asks for counters."""
        await ws.accept()
        sp = S(ws)
        q = ws.query_params
        try:
            rate = int(q.get("rate", "8000"))
            enc = q.get("encoding", "pcm16")
            prio = parse_priority(q.get("priority"), "call")
            dec = A.Decoder(enc)
            if rate not in (8000, 16000):
                raise ValueError("rate must be 8000 or 16000")
        except ValueError as e:
            await ws.send_text(json.dumps({"type": "error", "message": str(e)}))
            await ws.close(code=1003)
            return
        try:
            asr = await sp.stt_engine()
            ts = await sp.get("turn")
            silero = await sp.get("silero")
        except EngineUnavailable as e:
            await ws.send_text(json.dumps({"type": "error", "message": str(e)}))
            await ws.close(code=1011)
            return
        params = LocalParams()
        eager = q.get("eager", "1") != "0"
        send_lock = asyncio.Lock()

        async def emit(ev: dict):
            async with send_lock:
                await ws.send_text(json.dumps(ev))

        async def stt_run(fn, *args):
            return await sp.stt_pool().run(prio, fn, *args)

        def make(p: LocalParams, eg: bool) -> TurnStream:
            return TurnStream(rate=rate, params=p, vad=silero() if callable(silero) else new_silero(silero), transcribe=asr.transcribe_short,
                              turn_prob=ts.prob_stream, stt=stt_run, turn=sp.run_turn, emit=emit, eager=eg)
        ts_ = make(params, eager)
        await emit({"type": "ready", "rate": rate, "encoding": enc, "eager": eager, "params": params.to_dict()})
        started = False
        try:
            while True:
                m = await ws.receive()
                if m["type"] == "websocket.disconnect":
                    break
                if m.get("bytes") is not None:
                    started = True
                    await ts_.feed(dec(m["bytes"]))
                    continue
                try:
                    d = json.loads(m.get("text") or "{}")
                except json.JSONDecodeError:
                    continue
                if "params" in d and not started:
                    params = LocalParams.from_dict(d["params"])
                    eager = bool(d.get("eager", eager))
                    await ts_.close()
                    ts_ = make(params, eager)
                    await emit({"type": "ready", "rate": rate, "encoding": enc, "eager": eager,
                                "params": params.to_dict()})
                elif d.get("type") == "flush":
                    await ts_.flush()
                elif d.get("type") == "stats":
                    await emit({"type": "stats", **ts_.snapshot()})
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            await ts_.close()

    return app


def main():
    import socket

    import uvicorn
    s = Settings()
    os.environ.setdefault("HF_HOME", str(s.models / "hf"))   # before anything loads huggingface_hub
    socks = []
    for port in (s.port, *s.extra_ports):   # e.g. 8121 too: voice-core's old TTS address keeps working after the swap
        sk = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sk.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sk.bind((s.host, port))
        socks.append(sk)
    server = uvicorn.Server(uvicorn.Config(create_app(s), host=s.host, port=s.port, log_level="warning",
                                           access_log=False))
    server.run(sockets=socks)


if __name__ == "__main__":
    main()
