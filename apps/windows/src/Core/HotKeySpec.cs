namespace BuildApp.Core;

/// A global hot key as Settings shows and stores it: "Win+Space", "Ctrl+Alt+Space", "Ctrl+Shift+K". Modifier flags are
/// RegisterHotKey's (MOD_ALT 1, MOD_CONTROL 2, MOD_SHIFT 4, MOD_WIN 8); Key is a Windows virtual-key code.
public readonly record struct HotKeySpec(uint Mods, uint Key)
{
	public const uint Alt = 1, Ctrl = 2, Shift = 4, Win = 8;
	/// Ben, 2026-12-18 (question card) asked for "windows space?". Tried on Windows 11 (a test VM): RegisterHotKey accepts Win+Space, but the
	/// shell's keyboard-layout switcher takes the key first and the app never hears it, so the default is the Mac's ⌃⌥Space as Ctrl+Alt+Space.
	/// Settings can set any other key; one that Windows refuses outright falls back to Fallback and Settings says so.
	public const string Default = "Ctrl+Alt+Space", Fallback = "Ctrl+Alt+Space";

	static readonly Dictionary<string, uint> Named = new(StringComparer.OrdinalIgnoreCase)
	{
		["Space"] = 0x20, ["Enter"] = 0x0D, ["Tab"] = 0x09, ["Esc"] = 0x1B, ["Backspace"] = 0x08, ["Insert"] = 0x2D, ["Delete"] = 0x2E,
		["Home"] = 0x24, ["End"] = 0x23, ["PageUp"] = 0x21, ["PageDown"] = 0x22, ["Up"] = 0x26, ["Down"] = 0x28, ["Left"] = 0x25, ["Right"] = 0x27,
		[";"] = 0xBA, ["="] = 0xBB, [","] = 0xBC, ["-"] = 0xBD, ["."] = 0xBE, ["/"] = 0xBF, ["`"] = 0xC0, ["["] = 0xDB, ["\\"] = 0xDC, ["]"] = 0xDD, ["'"] = 0xDE,
	};

	public static HotKeySpec? Parse(string? s)
	{
		if (string.IsNullOrWhiteSpace(s)) return null;
		uint mods = 0, key = 0;
		var parts = s.Split('+', StringSplitOptions.TrimEntries);
		// "Ctrl++" style: an empty last part means the key is "+", which we do not offer
		if (parts.Any(p => p.Length == 0)) return null;
		for (var i = 0; i < parts.Length; i++)
		{
			var p = parts[i];
			var last = i == parts.Length - 1;
			switch (p.ToLowerInvariant())
			{
				case "ctrl" or "control" when !last: mods |= Ctrl; continue;
				case "alt" when !last: mods |= Alt; continue;
				case "shift" when !last: mods |= Shift; continue;
				case "win" or "windows" or "meta" when !last: mods |= Win; continue;
			}
			if (!last) return null;
			if (p.Length == 1 && char.IsAsciiLetterOrDigit(p[0])) key = char.ToUpperInvariant(p[0]);
			else if (p.Length is 2 or 3 && (p[0] is 'F' or 'f') && int.TryParse(p[1..], out var f) && f is >= 1 and <= 24) key = (uint)(0x70 + f - 1);
			else if (Named.TryGetValue(p, out var k)) key = k;
			else return null;
		}
		// a global key needs a modifier (a bare letter would be taken from every app), and Shift alone is still typing
		if (key == 0 || mods == 0 || mods == Shift) return null;
		return new HotKeySpec(mods, key);
	}

	public override string ToString()
	{
		var p = new List<string>();
		if ((Mods & Ctrl) != 0) p.Add("Ctrl");
		if ((Mods & Alt) != 0) p.Add("Alt");
		if ((Mods & Shift) != 0) p.Add("Shift");
		if ((Mods & Win) != 0) p.Add("Win");
		var key = Key;
		var name = Named.FirstOrDefault(kv => kv.Value == key).Key;
		p.Add(name ?? (Key is >= 0x70 and <= 0x87 ? "F" + (Key - 0x70 + 1) : ((char)Key).ToString()));
		return string.Join('+', p);
	}
}
