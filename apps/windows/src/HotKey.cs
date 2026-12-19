using BuildApp.Core;

namespace BuildApp;

/// The global Quick thought key (the Mac's HotKey.swift): RegisterHotKey, so no keyboard hook and no admin rights. Default Ctrl+Alt+Space
/// (HotKeySpec.Default says why not Win+Space). A key another app (or Windows) holds is reported in Settings.
sealed class HotKey : NativeWindow, IDisposable
{
	const int Id = 0xB0;
	public string? Active { get; private set; }
	public string? Note { get; private set; }
	public event Action? Pressed;

	public HotKey() { CreateHandle(new CreateParams()); }

	/// Register what Prefs says (or nothing when it is off). Returns the key in use.
	public string? Apply()
	{
		Native.UnregisterHotKey(Handle, Id);
		Active = null; Note = null;
		if (!Prefs.Now.HotKeyOn) return null;
		var want = Prefs.Now.HotKey;
		if (Try(want)) return Active;
		var why = $"{want} is taken (by Windows or another app).";
		if (want != HotKeySpec.Fallback && Try(HotKeySpec.Fallback)) { Note = $"{why} Using {HotKeySpec.Fallback} instead."; return Active; }
		Note = why + " Pick another key.";
		Log.Write($"hot key: {Note}");
		return null;
	}

	bool Try(string spec)
	{
		if (HotKeySpec.Parse(spec) is not { } k) return false;
		if (!Native.RegisterHotKey(Handle, Id, k.Mods | Native.MOD_NOREPEAT, k.Key)) return false;
		Active = k.ToString();
		return true;
	}

	/// Settings' key recorder: would this key work? (registers it to find out, then puts the current one back)
	public bool Test(string spec)
	{
		if (HotKeySpec.Parse(spec) is not { } k) return false;
		if (Active != null && HotKeySpec.Parse(Active) == k) return true;
		const int probe = Id + 1;
		var ok = Native.RegisterHotKey(Handle, probe, k.Mods | Native.MOD_NOREPEAT, k.Key);
		if (ok) Native.UnregisterHotKey(Handle, probe);
		return ok;
	}

	protected override void WndProc(ref Message m)
	{
		if (m.Msg == Native.WM_HOTKEY && (int)m.WParam == Id) { Pressed?.Invoke(); return; }
		base.WndProc(ref m);
	}

	public void Dispose() { Native.UnregisterHotKey(Handle, Id); DestroyHandle(); }
}
