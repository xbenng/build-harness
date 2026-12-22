// The in-app terminal on a Windows machine (agent/pty.mjs, agent/conpty.mjs; issue #30): a shell in a Windows pseudo console (ConPTY,
// Windows 10 1809 and later). Node has no ConPTY binding without a native addon, so the agent compiles this file once with the C#
// compiler that ships with Windows (.NET Framework 4's csc.exe: C# 5, so no newer syntax here) and runs the exe; nothing is installed.
// Usage: conpty.exe COLS ROWS CWD COMMANDLINE
//   stdin: frames of a letter, a 4-byte big-endian length and a body: I keystrokes (UTF-8) · W "COLS ROWS"
//   stdout: what the console shows, as VT sequences (UTF-8), byte for byte
//   exit code: the shell's; stdin closing ends the shell. A failure to start is one line on stderr and exit code 1.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

static class ConPty {
	[StructLayout(LayoutKind.Sequential)] struct COORD { public short X; public short Y; }
	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
		public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
		public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute; public int dwFlags;
		public short wShowWindow; public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
	}
	[StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
	[StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }

	[DllImport("kernel32.dll")] static extern int CreatePseudoConsole(COORD size, SafeFileHandle hInput, SafeFileHandle hOutput, uint dwFlags, out IntPtr phPC);
	[DllImport("kernel32.dll")] static extern int ResizePseudoConsole(IntPtr hPC, COORD size);
	[DllImport("kernel32.dll")] static extern void ClosePseudoConsole(IntPtr hPC);
	[DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out SafeFileHandle hRead, out SafeFileHandle hWrite, IntPtr sa, int size);
	[DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
	[DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr retSize);
	[DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
	[DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
	[DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
	[DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);

	const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000, CREATE_UNICODE_ENVIRONMENT = 0x00000400;
	const int STARTF_USESTDHANDLES = 0x00000100, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016;

	static COORD Size(string cols, string rows) {
		COORD c; c.X = (short)Math.Max(2, Math.Min(1000, int.Parse(cols))); c.Y = (short)Math.Max(2, Math.Min(500, int.Parse(rows))); return c;
	}
	static int Fail(string why) { Console.Error.WriteLine(why); return 1; }
	static bool ReadFull(Stream s, byte[] buf, int n) {
		int got = 0; while (got < n) { int k = s.Read(buf, got, n - got); if (k <= 0) return false; got += k; } return true;
	}

	static int Main(string[] args) {
		if (args.Length != 4) return Fail("usage: conpty COLS ROWS CWD COMMANDLINE");
		SafeFileHandle inRead, inWrite, outRead, outWrite;
		if (!CreatePipe(out inRead, out inWrite, IntPtr.Zero, 0) || !CreatePipe(out outRead, out outWrite, IntPtr.Zero, 0)) return Fail("could not make pipes: " + Marshal.GetLastWin32Error());
		IntPtr pc;
		int hr = CreatePseudoConsole(Size(args[0], args[1]), inRead, outWrite, 0, out pc);
		if (hr != 0) return Fail("could not make a pseudo console (Windows 10 1809 or later is needed): 0x" + hr.ToString("x8"));
		inRead.Dispose(); outWrite.Dispose(); // the pseudo console holds its own copies

		IntPtr size = IntPtr.Zero;
		InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
		IntPtr list = Marshal.AllocHGlobal(size);
		if (!InitializeProcThreadAttributeList(list, 1, 0, ref size) || !UpdateProcThreadAttribute(list, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, pc, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
			return Fail("could not attach the pseudo console: " + Marshal.GetLastWin32Error());
		STARTUPINFOEX si = new STARTUPINFOEX();
		si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
		si.StartupInfo.dwFlags = STARTF_USESTDHANDLES; // with no handles given: the shell talks to the pseudo console, not to this helper's pipes
		si.lpAttributeList = list;
		PROCESS_INFORMATION pi;
		if (!CreateProcessW(null, new StringBuilder(args[3]), IntPtr.Zero, IntPtr.Zero, false, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, args[2], ref si, out pi))
			return Fail("could not start " + args[3] + ": error " + Marshal.GetLastWin32Error());

		Stream stdout = Console.OpenStandardOutput();
		Thread pump = new Thread(delegate () {
			byte[] buf = new byte[16384];
			using (FileStream o = new FileStream(outRead, FileAccess.Read, 1)) {
				try { int n; while ((n = o.Read(buf, 0, buf.Length)) > 0) { stdout.Write(buf, 0, n); stdout.Flush(); } } catch (IOException) { }
			}
		});
		pump.Start();
		Thread keys = new Thread(delegate () {
			Stream stdin = Console.OpenStandardInput();
			byte[] head = new byte[5];
			try {
				using (FileStream w = new FileStream(inWrite, FileAccess.Write, 1)) {
					while (ReadFull(stdin, head, 5)) {
						int len = (head[1] << 24) | (head[2] << 16) | (head[3] << 8) | head[4];
						if (len < 0 || len > (1 << 20)) break;
						byte[] body = new byte[len];
						if (!ReadFull(stdin, body, len)) break;
						if (head[0] == (byte)'I') { w.Write(body, 0, len); w.Flush(); }
						else if (head[0] == (byte)'W') { string[] cr = Encoding.ASCII.GetString(body).Split(' '); if (cr.Length == 2) ResizePseudoConsole(pc, Size(cr[0], cr[1])); }
					}
				}
			} catch (IOException) { } catch (FormatException) { }
			TerminateProcess(pi.hProcess, 1); // build closed the terminal
		});
		keys.IsBackground = true;
		keys.Start();

		WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
		uint code; GetExitCodeProcess(pi.hProcess, out code);
		ClosePseudoConsole(pc); // flushes what is left and closes the output pipe, so the pump ends
		pump.Join(3000);
		return (int)code;
	}
}
