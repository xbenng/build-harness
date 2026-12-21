using System.Runtime.InteropServices;

namespace BuildApp;

/// Win32 calls the app needs (window chrome, the global hot key, the taskbar badge, the Start-menu shortcut).
static partial class Native
{
	public const int WM_NCCALCSIZE = 0x0083, WM_NCHITTEST = 0x0084, WM_HOTKEY = 0x0312, WM_SYSCOMMAND = 0x0112, WM_NCLBUTTONDOWN = 0x00A1,
		WM_DWMCOLORIZATIONCOLORCHANGED = 0x0320, WM_SETTINGCHANGE = 0x001A, WM_ACTIVATE = 0x0006;
	public const int HTCLIENT = 1, HTCAPTION = 2, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14;
	public const int MOD_NOREPEAT = 0x4000;
	public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20, DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWA_BORDER_COLOR = 34, DWMWA_CAPTION_COLOR = 35;
	public const int DWMWCP_ROUND = 2, DWMWCP_DONOTROUND = 1;
	public const int DWMWA_NCRENDERING_POLICY = 2, DWMNCRP_DISABLED = 1, DWMWA_COLOR_NONE = unchecked((int)0xFFFFFFFE);
	public const int SM_CXPADDEDBORDER = 92, SM_CYSIZEFRAME = 33;
	public const int SW_SHOWNOACTIVATE = 4;
	public const uint MF_STRING = 0, MF_SEPARATOR = 0x800;
	public const int GW_OWNER = 4;

	[StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
	[StructLayout(LayoutKind.Sequential)] public struct NCCALCSIZE_PARAMS { public RECT rgrc0, rgrc1, rgrc2; public IntPtr lppos; }
	[StructLayout(LayoutKind.Sequential)] public struct MARGINS { public int left, right, top, bottom; }

	[LibraryImport("dwmapi.dll")] public static partial int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
	[LibraryImport("dwmapi.dll")] public static partial int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);
	[LibraryImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool RegisterHotKey(IntPtr hwnd, int id, uint mods, uint vk);
	[LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool UnregisterHotKey(IntPtr hwnd, int id);
	[LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool SetForegroundWindow(IntPtr hwnd);
	[LibraryImport("user32.dll")] public static partial IntPtr GetForegroundWindow();
	[LibraryImport("user32.dll", StringMarshalling = StringMarshalling.Utf16)] public static partial uint RegisterWindowMessageW(string name);
	[LibraryImport("user32.dll")] public static partial IntPtr GetWindow(IntPtr hwnd, int cmd);
	[LibraryImport("user32.dll")] public static partial uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
	[LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool ShowWindow(IntPtr hwnd, int cmd);
	[LibraryImport("user32.dll")] public static partial int GetSystemMetricsForDpi(int index, uint dpi);
	[LibraryImport("user32.dll")] public static partial uint GetDpiForWindow(IntPtr hwnd);
	[LibraryImport("user32.dll")] public static partial IntPtr GetSystemMenu(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool revert);
	[LibraryImport("user32.dll", StringMarshalling = StringMarshalling.Utf16)] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool AppendMenuW(IntPtr menu, uint flags, nuint id, string? text);
	[LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool ReleaseCapture();
	[LibraryImport("user32.dll")] public static partial IntPtr SendMessageW(IntPtr hwnd, int msg, IntPtr w, IntPtr l);
	[LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool DestroyIcon(IntPtr icon);
	[LibraryImport("shell32.dll", StringMarshalling = StringMarshalling.Utf16)] public static partial int SetCurrentProcessExplicitAppUserModelID(string id);

	[LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static partial bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
	/// Ask Windows to measure the frame again (SWP_FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE)
	public static void SetWindowPos(IntPtr hwnd) => SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, 0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010);

	[LibraryImport("gdi32.dll")] public static partial IntPtr CreateRectRgn(int l, int t, int r, int b);
	[LibraryImport("gdi32.dll")] public static partial IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
	[LibraryImport("gdi32.dll")] public static partial int CombineRgn(IntPtr dst, IntPtr a, IntPtr b, int mode);
	[LibraryImport("gdi32.dll")] [return: MarshalAs(UnmanagedType.Bool)] public static partial bool DeleteObject(IntPtr o);
	[LibraryImport("user32.dll")] public static partial int SetWindowRgn(IntPtr hwnd, IntPtr rgn, [MarshalAs(UnmanagedType.Bool)] bool redraw);

	public static void Dwm(IntPtr h, int attr, int v) { try { DwmSetWindowAttribute(h, attr, ref v, 4); } catch { } }
	/// A COLORREF (0x00BBGGRR) for DWM
	public static int ColorRef(Color c) => c.R | (c.G << 8) | (c.B << 16);

	/// Is `hwnd` this window or a window owned by it (a file chooser, a dialog the page opened)?
	public static bool OwnedBy(IntPtr hwnd, IntPtr owner)
	{
		for (var i = 0; i < 6 && hwnd != IntPtr.Zero; i++) { if (hwnd == owner) return true; hwnd = GetWindow(hwnd, GW_OWNER); }
		return false;
	}

	// ITaskbarList3: the overlay on the taskbar button (the Dock badge's counterpart)
	[ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	public interface ITaskbarList3
	{
		void HrInit(); void AddTab(IntPtr h); void DeleteTab(IntPtr h); void ActivateTab(IntPtr h); void SetActiveAlt(IntPtr h);
		void MarkFullscreenWindow(IntPtr h, [MarshalAs(UnmanagedType.Bool)] bool full);
		void SetProgressValue(IntPtr h, ulong done, ulong total); void SetProgressState(IntPtr h, int flags);
		void RegisterTab(IntPtr tab, IntPtr main); void UnregisterTab(IntPtr tab); void SetTabOrder(IntPtr tab, IntPtr before);
		void SetTabActive(IntPtr tab, IntPtr main, uint reserved); void ThumbBarAddButtons(IntPtr h, uint n, IntPtr b);
		void ThumbBarUpdateButtons(IntPtr h, uint n, IntPtr b); void ThumbBarSetImageList(IntPtr h, IntPtr list);
		void SetOverlayIcon(IntPtr h, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string? desc);
	}
	[ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090"), ClassInterface(ClassInterfaceType.None)] public class TaskbarList { }

	// IShellLinkW + IPersistFile: the Start-menu shortcut (toasts from an unpackaged app need one)
	[ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	public interface IShellLinkW
	{
		void GetPath(IntPtr f, int n, IntPtr fd, int flags); void GetIDList(out IntPtr p); void SetIDList(IntPtr p);
		void GetDescription(IntPtr s, int n); void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string s);
		void GetWorkingDirectory(IntPtr s, int n); void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string s);
		void GetArguments(IntPtr s, int n); void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string s);
		void GetHotkey(out short k); void SetHotkey(short k); void GetShowCmd(out int c); void SetShowCmd(int c);
		void GetIconLocation(IntPtr s, int n, out int i); void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string s, int i);
		void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string s, int r); void Resolve(IntPtr h, int f);
		void SetPath([MarshalAs(UnmanagedType.LPWStr)] string s);
	}
	[ComImport, Guid("0000010b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	public interface IPersistFile
	{
		void GetClassID(out Guid g); [PreserveSig] int IsDirty();
		void Load([MarshalAs(UnmanagedType.LPWStr)] string f, int mode);
		void Save([MarshalAs(UnmanagedType.LPWStr)] string f, [MarshalAs(UnmanagedType.Bool)] bool remember);
		void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string f); void GetCurFile(out IntPtr f);
	}
	[ComImport, Guid("00021401-0000-0000-C000-000000000046"), ClassInterface(ClassInterfaceType.None)] public class ShellLink { }
}
