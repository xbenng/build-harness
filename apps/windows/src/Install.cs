using System.Diagnostics;
using Microsoft.Toolkit.Uwp.Notifications;
using Microsoft.Win32;

namespace BuildApp;

/// Per-user install, no admin (docs/features/windows-app.md "Install"): the exe copies itself to %LOCALAPPDATA%\Programs\BuildApp, adds a
/// Start-menu shortcut (toasts from an unpackaged app need one), an Apps & features entry whose Uninstall runs `Build.exe --uninstall`,
/// and the buildapp:// and buildvoice:// links (the second is how the browser hands a sign-in back). Start with Windows is a Run key.
static class Install
{
	const string Uninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\BuildApp";
	const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
	// "Build" is what the Start menu shows; another app's Build.lnk is left alone (ours is then "Build app.lnk"), and uninstall removes only
	// a shortcut that points into our install folder
	static string Programs => Environment.GetFolderPath(Environment.SpecialFolder.Programs);
	static readonly string[] LinkNames = ["Build.lnk", "Build app.lnk"];
	static string StartMenu => LinkNames.Select(n => Path.Combine(Programs, n)).FirstOrDefault(p => !File.Exists(p) || Ours(p)) ?? Path.Combine(Programs, LinkNames[1]);
	static bool Ours(string lnk)
	{
		var buf = System.Runtime.InteropServices.Marshal.AllocHGlobal(520 * 2);
		try
		{
			var link = (Native.IShellLinkW)new Native.ShellLink();
			((Native.IPersistFile)link).Load(lnk, 0);
			link.GetPath(buf, 520, IntPtr.Zero, 0);
			var target = System.Runtime.InteropServices.Marshal.PtrToStringUni(buf) ?? "";
			return target.StartsWith(Paths.InstallDir + "\\", StringComparison.OrdinalIgnoreCase) || string.Equals(target, Paths.Exe, StringComparison.OrdinalIgnoreCase);
		}
		catch { return false; }
		finally { System.Runtime.InteropServices.Marshal.FreeHGlobal(buf); }
	}

	public static bool IsInstalled => string.Equals(Path.GetFullPath(Paths.Exe), Path.GetFullPath(Paths.InstalledExe), StringComparison.OrdinalIgnoreCase);
	public static bool HasInstalledCopy => File.Exists(Paths.InstalledExe);

	public enum Offer { RunHere, Started, Cancelled }

	/// Running from somewhere else (Downloads): offer to install. Started = the installed copy is starting and this process should end;
	/// Cancelled = the user said Cancel (at launch: do not run at all). The caller decides what ending means.
	public static Offer OfferAtLaunch()
	{
		if (IsInstalled) { RegisterSchemes(); return Offer.RunHere; }
		var newer = HasInstalledCopy ? FileVersionInfo.GetVersionInfo(Paths.InstalledExe).FileVersion : null;
		var text = newer == null
			? "Install Build for this Windows user?\n\nIt goes in your user folder (no admin needed), gets a Start menu entry, and can be removed from Settings → Apps."
			: $"Build {newer} is already installed. Replace it with this copy ({Paths.Version})?";
		var r = Ask(text, "Build", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button1);
		if (r == DialogResult.Cancel) return Offer.Cancelled;
		if (r == DialogResult.No) { Prefs.Now.DeclinedInstall = Paths.Version; Prefs.Now.Save(); RegisterSchemes(); return Offer.RunHere; } // run from here, and do not ask again for this version
		try
		{
			Directory.CreateDirectory(Paths.InstallDir);
			File.Copy(Paths.Exe, Paths.InstalledExe, true);
			Register(Paths.InstalledExe);
			Program.ReleaseSingle(); // the installed copy is about to start and must be the one running
			Process.Start(new ProcessStartInfo(Paths.InstalledExe, $"--wait-pid {Environment.ProcessId}") { UseShellExecute = false });
			return Offer.Started;
		}
		catch (Exception e)
		{
			Ask($"Could not install: {e.Message}\n\nBuild runs from here this time.", "Build", MessageBoxButtons.OK, MessageBoxIcon.Warning);
			RegisterSchemes();
			return Offer.RunHere;
		}
	}

	/// The Start-menu shortcut, the Apps & features entry and the links, all pointing at `exe`.
	public static void Register(string exe)
	{
		try
		{
			var link = (Native.IShellLinkW)new Native.ShellLink();
			link.SetPath(exe);
			link.SetWorkingDirectory(Path.GetDirectoryName(exe)!);
			link.SetDescription("Build");
			link.SetIconLocation(exe, 0);
			((Native.IPersistFile)link).Save(StartMenu, true);
		}
		catch (Exception e) { Log.Write($"shortcut: {e.Message}"); }
		using (var k = Registry.CurrentUser.CreateSubKey(Uninstall))
		{
			k.SetValue("DisplayName", "Build");
			k.SetValue("DisplayVersion", Paths.Version);
			k.SetValue("Publisher", "build");
			k.SetValue("DisplayIcon", exe);
			k.SetValue("InstallLocation", Path.GetDirectoryName(exe)!);
			k.SetValue("UninstallString", $"\"{exe}\" --uninstall");
			k.SetValue("NoModify", 1, RegistryValueKind.DWord);
			k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
			try { k.SetValue("EstimatedSize", (int)(new FileInfo(exe).Length / 1024), RegistryValueKind.DWord); } catch { }
		}
		RegisterSchemes(exe);
		if (StartsWithWindows) StartWithWindows(true, exe);
	}

	/// buildapp:// (open a chat) and buildvoice:// (the sign-in result) start this exe; refreshed at every launch so they follow it.
	public static void RegisterSchemes(string? exe = null)
	{
		exe ??= Paths.Exe;
		foreach (var scheme in new[] { "buildapp", "buildvoice" })
		{
			using var k = Registry.CurrentUser.CreateSubKey($@"Software\Classes\{scheme}");
			k.SetValue("", $"URL:{scheme}");
			k.SetValue("URL Protocol", "");
			using var cmd = k.CreateSubKey(@"shell\open\command");
			cmd.SetValue("", $"\"{exe}\" \"%1\"");
		}
	}

	/// A message box in front of everything: install and uninstall run with no window of their own (and after the running copy quit,
	/// which took the foreground with it), so a plain one opens behind whatever was in front.
	public static DialogResult Ask(string text, string caption, MessageBoxButtons buttons = MessageBoxButtons.OK, MessageBoxIcon icon = MessageBoxIcon.None, MessageBoxDefaultButton def = MessageBoxDefaultButton.Button1)
	{
		using var top = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000), Size = new Size(1, 1), Opacity = 0 };
		top.Show();
		Native.SetForegroundWindow(top.Handle);
		return MessageBox.Show(top, text, caption, buttons, icon, def);
	}

	public static bool StartsWithWindows
	{
		get { using var k = Registry.CurrentUser.OpenSubKey(RunKey); return k?.GetValue("BuildApp") != null; }
	}
	public static void StartWithWindows(bool on, string? exe = null)
	{
		using var k = Registry.CurrentUser.CreateSubKey(RunKey);
		if (on) k.SetValue("BuildApp", $"\"{exe ?? (IsInstalled || !HasInstalledCopy ? Paths.Exe : Paths.InstalledExe)}\" --background");
		else k.DeleteValue("BuildApp", false);
	}

	/// Build.exe --uninstall (Apps & features, or Settings): the shortcut, the entries, the links, toasts, and (if asked) sign-ins and
	/// settings; the exe's folder is removed once this process has ended.
	public static void Remove()
	{
		var r = Ask("Uninstall Build?\n\nYes also removes its settings and sign-ins on this PC. No keeps them for a later install.", "Uninstall Build", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
		if (r == DialogResult.Cancel) return;
		Program.AskRunningToQuit();
		foreach (var n in LinkNames) { var p = Path.Combine(Programs, n); if (File.Exists(p) && Ours(p)) try { File.Delete(p); } catch { } }
		try { Registry.CurrentUser.DeleteSubKeyTree(Uninstall, false); } catch { }
		foreach (var s in new[] { "buildapp", "buildvoice" }) try { Registry.CurrentUser.DeleteSubKeyTree($@"Software\Classes\{s}", false); } catch { }
		StartWithWindows(false);
		try { ToastNotificationManagerCompat.Uninstall(); } catch { }
		var dirs = new List<string>();
		if (Directory.Exists(Paths.InstallDir)) dirs.Add(Paths.InstallDir);
		if (r == DialogResult.Yes && Directory.Exists(Paths.Data)) dirs.Add(Paths.Data);
		if (dirs.Count > 0)
		{
			// once this process (and the web engine's helpers, which may take a moment longer) has gone: wait for our PID, then retry
			// the delete for up to half a minute
			// the paths go in as base64 (a name with any kind of quote mark cannot break the script)
			var list = string.Join(",", dirs.Select(d => $"[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('{Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(d))}'))"));
			var ps = $"Wait-Process -Id {Environment.ProcessId} -ErrorAction SilentlyContinue; foreach ($i in 1..15) {{ $left = @({list}) | Where-Object {{ Test-Path -LiteralPath $_ }}; if (-not $left) {{ break }}; $left | ForEach-Object {{ Remove-Item -LiteralPath $_ -Recurse -Force -ErrorAction SilentlyContinue }}; Start-Sleep -Seconds 2 }}";
			Process.Start(new ProcessStartInfo("powershell.exe", $"-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand {Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(ps))}") { CreateNoWindow = true, UseShellExecute = false });
		}
		Ask("Build has been uninstalled.", "Build");
	}
}
