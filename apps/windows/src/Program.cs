using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using BuildApp.Core;
using Microsoft.Toolkit.Uwp.Notifications;

namespace BuildApp;

/// Start-up (the Mac's App.swift): one running Build per Windows user. A second start (the Start menu again, a buildapp:// link, the
/// browser handing back a sign-in through buildvoice://) passes its arguments to the running one over a named pipe and ends.
/// Arguments: a buildapp:// or buildvoice:// link, --background (start with Windows: tray only), --updated, --uninstall, --quit,
/// --wait-pid <pid> <start ticks> (start once that process has ended; Core/WaitPid.cs), --dump <pid> <file> (Watchdog.cs).
static class Program
{
	// per user and per Windows session (the mutex is session-local; the pipe name is machine-wide, so it carries the session too)
	static readonly string Id = "BuildApp-" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Environment.UserDomainName + "\\" + Environment.UserName)))[..12]
		+ "-" + System.Diagnostics.Process.GetCurrentProcess().SessionId;
	static Mutex? single;

	[STAThread]
	static void Main(string[] args)
	{
		if (args.Contains("--dump")) { Environment.ExitCode = Watchdog.WriteDump(args); return; } // the hang watchdog's helper (Watchdog.cs)
		if (args.Contains("--uninstall")) { ApplicationConfiguration.Initialize(); Install.Remove(); return; }
		// a restart (an update, the web engine going away): the old process must be gone before we look for a running Build
		if (Core.WaitPid.Parse(args) is { } w)
		{
			try
			{
				using var old = System.Diagnostics.Process.GetProcessById(w.Pid);
				// only that same process (Core/WaitPid.cs): the id may already belong to another program of the user's
				var same = Core.WaitPid.Same(w.Start, old.StartTime);
				if (same || w.Start == null)
				{
					// a process the hang watchdog killed can linger in a driver call (and keep the single-instance mutex): give it a minute,
					// then end it again, or this start would find "Build already running" and quietly leave nothing running
					if (!old.WaitForExit(60_000) && same) { try { old.Kill(); } catch { } old.WaitForExit(10_000); }
				}
			}
			catch { }
			args = w.Others;
		}
		// the toolkit starts the exe with -ToastActivated when a toast is clicked while no Build runs: that is an ordinary start
		single = new Mutex(true, Id, out var first);
		if (!first) { Send(args.Length > 0 ? args : ["--show"]); return; }
		if (args.Contains("--quit")) return;
		try { Native.SetCurrentProcessExplicitAppUserModelID("Build.App"); } catch { }
		Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
		ApplicationConfiguration.Initialize();
		Application.SetColorMode(SystemColorMode.Dark);
		Ui.Thread = Environment.CurrentManagedThreadId;
		// before anything is made: AppMain's fields (tray, push, updater) already post to the UI thread
		Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException); // before any control: the context below makes one
		SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
		Ui.Context = SynchronizationContext.Current;
		Application.ThreadException += (_, e) => Log.Write($"unhandled: {e.Exception}");
		AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Write($"fatal: {e.ExceptionObject}");
		if (!WebEngineThere()) return;
		Watchdog.Start();
		// run from Downloads (not the installed copy): offer to install, once per version
		if (!Install.IsInstalled && !args.Contains("--background") && !args.Contains("--updated") && Prefs.Now.DeclinedInstall != Paths.Version)
		{
			if (Install.OfferAtLaunch() != Install.Offer.RunHere) return;
		}
		Install.RegisterSchemes();
		using var app = new AppMain(args);
		// a test PC can make the UI thread hang on purpose to check the watchdog (docs/features/windows-app.md "Hangs")
		if (int.TryParse(Environment.GetEnvironmentVariable("BUILD_TEST_HANG_S"), out var hang) && hang > 0)
		{
			var t = new System.Windows.Forms.Timer { Interval = 20_000 };
			t.Tick += (_, _) => { t.Stop(); Log.Write($"test: hanging the UI thread for {hang} s"); Thread.Sleep(hang * 1000); };
			t.Start();
		}
		Listen(app);
		Application.Run(app);
		GC.KeepAlive(single);
	}

	/// WebView2's runtime comes with Windows 11 and current Windows 10; a PC without it gets told where to find it.
	static bool WebEngineThere()
	{
		try { if (!string.IsNullOrEmpty(Microsoft.Web.WebView2.Core.CoreWebView2Environment.GetAvailableBrowserVersionString())) return true; }
		catch (Exception e) { Log.Write($"webview2: {e.Message}"); }
		if (Install.Ask("Build needs Microsoft's WebView2 Runtime, which is not on this PC.\n\nOpen Microsoft's download page for it?", "Build", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
			try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("https://developer.microsoft.com/microsoft-edge/webview2/") { UseShellExecute = true }); } catch { }
		return false;
	}

	/// Before a restart (an update): the new process must find no Build running.
	public static void ReleaseSingle() { try { single?.ReleaseMutex(); single?.Dispose(); } catch { } single = null; }

	/// Hand our arguments to the running Build. False when nobody answered.
	static bool Send(string[] args)
	{
		try
		{
			using var c = new NamedPipeClientStream(".", Id, PipeDirection.Out, PipeOptions.CurrentUserOnly); // only a pipe this user made
			c.Connect(3000);
			var b = Encoding.UTF8.GetBytes(string.Join('\n', args));
			c.Write(b, 0, b.Length);
			return true;
		}
		catch { return false; }
	}

	/// Used by install and uninstall: the running copy quits (so its exe can be replaced), and we wait for it.
	public static void AskRunningToQuit()
	{
		if (Mutex.TryOpenExisting(Id, out var m))
		{
			// the mutex is ours when we are the running copy: nothing to ask
			if (single != null) { m.Dispose(); return; }
			Send(["--quit"]);
			try { m.WaitOne(8000); m.ReleaseMutex(); } catch (AbandonedMutexException) { } catch { }
			m.Dispose();
		}
	}

	static void Listen(AppMain app)
	{
		var t = new Thread(() =>
		{
			while (true)
			{
				try
				{
					using var s = new NamedPipeServerStream(Id, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.CurrentUserOnly);
					s.WaitForConnection();
					using var r = new StreamReader(s, Encoding.UTF8);
					var args = r.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries);
					Ui.Post(() => app.Handle(args));
				}
				catch (Exception e) { Log.Write($"pipe: {e.Message}"); Thread.Sleep(1000); }
			}
		}) { IsBackground = true, Name = "single-instance pipe" };
		t.Start();
	}
}

/// Everything the app runs while it is up: the main window, the tray, the Quick thought panel and its key, notifications, updates.
sealed class AppMain : ApplicationContext
{
	public static AppMain? Current { get; private set; }
	public readonly MainWindow Main;
	public readonly Tray Tray = new();
	public readonly Push Push = new();
	public readonly HotKey HotKey = new();
	public readonly Updater Updater = new();
	QuickThought? panel;
	SettingsWindow? settings;
	Action? restart;

	public AppMain(string[] args)
	{
		Current = this;
		Main = new MainWindow();
		HotKey.Pressed += QuickThought;
		HotKey.Apply();
		Tray.Install();
		Main.CreateControl();
		var background = args.Contains("--background");
		if (!background) Main.ShowMain(); else { var _ = Main.Handle; }
		Main.Start();
		Updater.Start();
		Handle(args.Where(a => a.Contains("://")).ToArray());
	}

	public QuickThought Panel => panel ??= new QuickThought();

	/// Arguments from Windows or a second start.
	public void Handle(string[] args)
	{
		foreach (var a in args)
		{
			if (a == "--quit") { Quit(); return; }
			if (a == "--show") Main.ShowMain();
			else if (a.StartsWith("buildvoice://", StringComparison.OrdinalIgnoreCase)) Auth.Callback(a);
			else if (a.StartsWith("buildapp://", StringComparison.OrdinalIgnoreCase)) Main.Open(a);
		}
		if (args.Length == 0) Main.ShowMain();
	}

	public void QuickThought() => Panel.Toggle();

	/// The page loaded signed in, or found it is not.
	public void SignedInChanged()
	{
		if (Main.PageReady)
		{
			Panel.Preload(3); // the Quick thought panel's page, so the key is instant
			Push.Start();
			_ = Tray.Poll();
		}
		else { Push.Stop(); Tray.SignedOutNow(); }
	}

	public void ServerChanged() { Push.Stop(); panel?.Reset(); _ = Tray.Poll(); }

	/// No build window in use: a staged update can go in now.
	public bool Idle => !Main.Visible && panel?.Visible != true && (settings == null || settings.IsDisposed || !settings.Visible) && Application.OpenForms.OfType<PopupWindow>().All(p => !p.Visible);
	public void HiddenNow() { if (!Main.Quitting && Updater.Ready && Prefs.Now.AutoUpdate && Idle) Updater.Apply(); }

	public void ShowSettings()
	{
		if (settings == null || settings.IsDisposed) settings = new SettingsWindow();
		settings.Show();
		settings.Activate();
	}

	public void CheckForUpdates(bool byHand)
	{
		if (Updater.Ready && byHand) { Updater.Apply(); return; }
		_ = Updater.Check(byHand).ContinueWith(_ => Ui.Post(() => { if (byHand) Tray.Notify(Updater.Status); settings?.RefreshState(); }));
	}

	/// The WebView2 runtime itself went away (an update of it, a crash): start over.
	public void WebEngineDied() => Quit(restart: Restart(Paths.Exe, "--updated"));

	/// Start `exe` again once this process has ended (it waits for our PID before it looks for a running Build).
	public static Action Restart(string exe, string args)
	{
		var wait = WaitArg;
		return () => System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(exe, $"{args} {wait}") { UseShellExecute = false });
	}

	/// --wait-pid with this process's id and start time, for the copy that takes over (Core/WaitPid.cs).
	public static string WaitArg
	{
		get { using var me = System.Diagnostics.Process.GetCurrentProcess(); return Core.WaitPid.Arg(Environment.ProcessId, me.StartTime); }
	}

	public void Quit(Action? restart = null)
	{
		if (Main.Quitting) return;
		Watchdog.Stop(); // a slow exit is not a hang
		this.restart = restart;
		Main.Quitting = true;
		Main.Close();
		ExitThread();
	}

	protected override void ExitThreadCore()
	{
		Watchdog.Stop();
		Push.Dispose(); HotKey.Dispose(); Tray.Dispose(); Updater.Dispose();
		base.ExitThreadCore();
		if (restart != null) { Program.ReleaseSingle(); restart(); }
	}
}
