import pytest


@pytest.fixture(autouse=True)
def voices_dir(tmp_path, monkeypatch):
    """Every speech test gets an empty Chatterbox voices folder (when the local add-on is there): none reads or writes
    the real presets."""
    d = tmp_path / "voices"
    monkeypatch.setenv("CHATTERBOX_VOICES_DIR", str(d))
    return d


@pytest.fixture(autouse=True)
def level_file(tmp_path, monkeypatch):
    """Every test gets its own voice loudness table (speech/level.py): none reads or writes the real one."""
    f = tmp_path / "voice-loudness.json"
    monkeypatch.setenv("SPEECH_LEVEL_FILE", str(f))
    from speech import level
    level.configure(f, True)
    return f
