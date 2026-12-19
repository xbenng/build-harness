"""Even loudness across voices (speech/level.py): the measure, the table, and the gain on real requests through the app."""
from __future__ import annotations

import io
import json

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from speech import level as L
from speech import server as srv

from .test_speech import FakeTTS, fakes, settings

SR = 24000


def tone(amp, seconds=1.0, sr=SR):
    t = np.arange(int(sr * seconds)) / sr
    return (amp * np.sin(2 * np.pi * 300 * t)).astype(np.float32)


def rms_db(x):
    x = np.asarray(x, np.float64)
    return 10 * np.log10(np.mean(x * x))


def test_measure_counts_speech_not_pauses():
    m = L.Measure(SR)
    m.add(tone(0.1, 1.0))
    m.add(np.zeros(SR * 2, np.float32))         # two seconds of pause do not lower it
    for piece in np.array_split(tone(0.1, 0.5), 7):  # odd-sized pieces: the 20 ms frames carry over
        m.add(piece)
    assert abs(m.db - 20 * np.log10(0.1 / np.sqrt(2))) < 0.2
    assert abs(m.seconds - 1.5) < 0.05
    assert 0.09 < m.peak <= 0.1001


def test_gain_rules():
    lv = L.Leveler(None)
    assert lv.gain("pocket:new") == 1.0          # never heard: as it comes
    assert abs(20 * np.log10(L.Leveler.gain_for(L.TARGET_DB - 6, 0.2)) - 6) < 0.01
    assert abs(20 * np.log10(L.Leveler.gain_for(-80, 0.001)) - L.MAX_UP_DB) < 0.01   # capped
    assert abs(20 * np.log10(L.Leveler.gain_for(0, 0.9)) + L.MAX_DOWN_DB) < 0.01
    assert L.Leveler.gain_for(L.TARGET_DB - 10, 0.5) == L.PEAK_CEIL / 0.5           # the peak caps a boost
    assert L.Leveler.gain_for(L.TARGET_DB - 1, 0.99) == 1.0                         # but never turns a voice down by itself


def test_learning_moves_slowly_and_ignores_scraps(tmp_path):
    lv = L.Leveler(tmp_path / "t.json")
    m = L.Measure(SR); m.add(tone(0.01, 0.2))
    lv.learn("pocket:a", m)
    assert not lv.known("pocket:a")              # under MIN_SPEECH_S: teaches nothing
    m = L.Measure(SR); m.add(tone(0.1, 2.0))
    lv.learn("pocket:a", m)
    first = lv.table["pocket:a"]["db"]
    m = L.Measure(SR); m.add(tone(0.4, 2.0))     # 12 dB louder
    lv.learn("pocket:a", m)
    moved = lv.table["pocket:a"]["db"] - first
    assert abs(moved - 12 * L.MAX_WEIGHT) < 0.1   # a quarter of the way at most (in dB): a few dB, not all of it


def test_table_round_trip_and_unwritable_folder(tmp_path):
    f = tmp_path / "loud.json"
    lv = L.Leveler(f)
    m = L.Measure(SR); m.add(tone(0.05, 1.0))
    lv.learn("pocket:x", m); lv.save(force=True)
    back = L.Leveler(f)
    assert back.table == lv.table and back.gain("pocket:x") > 1.0
    assert json.loads(f.read_text())["target_db"] == L.TARGET_DB
    f.write_text("not json")
    assert L.Leveler(f).table == {}
    ro = tmp_path / "ro"; ro.mkdir(); ro.chmod(0o500)
    try:
        lv2 = L.Leveler(ro / "sub" / "t.json")
        lv2.learn("pocket:x", m); lv2.save(force=True)   # no error: kept in memory
        assert lv2.known("pocket:x")
    finally:
        ro.chmod(0o700)


def test_soft_knee_never_clips():
    y = L.apply(tone(0.5), 3.0)
    assert float(np.abs(y).max()) <= 1.0 and float(np.abs(y).max()) > 0.9
    x = tone(0.1)
    assert L.apply(x, 1.0) is x


class Quiet(FakeTTS):
    """FakeTTS whose voices speak at different levels: alba at 0.3, cosette at 0.06 (14 dB quieter)."""
    AMP = {"alba": 0.3, "cosette": 0.06}

    def stream(self, text, voice, speed, stop):
        a = self.AMP.get(voice, 0.3) / 0.3
        for samples, gap in super().stream(text, voice, speed, stop):
            yield samples * np.float32(a), gap


def _pcm(c, voice, **extra):
    with c.stream("POST", "/tts/stream", json={"text": "one two three four five six seven eight nine ten", "voice": voice, **extra}) as r:
        assert r.status_code == 200
        return np.frombuffer(b"".join(r.iter_bytes()), "<i2").astype(np.float32) / 32768


def test_voices_come_out_at_one_level_through_the_app(level_file):
    with TestClient(srv.create_app(settings(), fakes(pocket=Quiet("pocket")))) as c:
        raw_gap = rms_db(_pcm(c, "alba")) - rms_db(_pcm(c, "cosette"))   # first jobs: as they come, and learned
        assert abs(raw_gap - 14) < 0.5
        alba, cosette = rms_db(_pcm(c, "alba")), rms_db(_pcm(c, "cosette"))
        assert abs(alba - cosette) < 0.5                                  # from the second sentence on: one level
        assert abs(alba - L.TARGET_DB) < 1.0
        off = rms_db(_pcm(c, "cosette", level=False))                    # a request can ask for the engine's own level
        assert abs(off - 20 * np.log10(0.06 / np.sqrt(2))) < 0.5
        st = c.get("/status").json()["level"]
        assert st["on"] and "pocket:cosette" in st["voices"] and st["voices"]["pocket:cosette"]["gain_db"] > 8
        # the phone path keeps its own level (phone.Shaper): no table gain on 8 kHz shaped audio
        with c.stream("POST", "/tts/stream", json={"text": "one two", "voice": "cosette", "format": "mulaw", "rate": 8000}) as r:
            assert r.status_code == 200
    assert "pocket:cosette" in json.loads(level_file.read_text())["voices"]   # written at shutdown


def test_a_new_voice_whole_clip_levels_itself():
    with TestClient(srv.create_app(settings(), fakes(pocket=Quiet("pocket")))) as c:
        r = c.post("/tts", json={"text": "one two three four five six seven eight nine ten", "voice": "cosette", "format": "wav"})
        x, _ = sf.read(io.BytesIO(r.content), dtype="float32")
        assert abs(rms_db(x) - L.TARGET_DB) < 1.0                          # its very first clip, already at the level
