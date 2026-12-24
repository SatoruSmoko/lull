using System;
using System.Runtime.InteropServices;

// Minimal, dependency-free helper for the monitors:
//   (no args)  ask Windows to power off every display
//   --wake     wake the displays (power-on message + a tiny real input nudge)
//   --check    verify the helper starts
// Lull itself remains responsible for keeping the system (and its servers) awake.
internal static class DisplayOff
{
    private const uint WM_SYSCOMMAND = 0x0112;
    private const uint SC_MONITORPOWER = 0xF170;
    private const int MONITOR_OFF = 2;
    private const int MONITOR_ON = -1;
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private static readonly IntPtr HWND_BROADCAST = new IntPtr(0xFFFF);

    private const uint INPUT_MOUSE = 0;
    private const uint MOUSEEVENTF_MOVE = 0x0001;

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    // The real Win32 INPUT is a tag + union of MOUSEINPUT/KEYBDINPUT/HARDWAREINPUT.
    // MOUSEINPUT is the largest union member, so it alone gives the right layout.
    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public MOUSEINPUT mi;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(
        IntPtr hWnd,
        uint msg,
        UIntPtr wParam,
        IntPtr lParam,
        uint flags,
        uint timeout,
        out UIntPtr result);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    private static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--check")
        {
            Console.WriteLine("DisplayOff helper ready (off/wake)");
            return 0;
        }

        if (args.Length > 0 && args[0] == "--wake")
        {
            return WakeDisplays();
        }

        return TurnDisplaysOff();
    }

    private static int TurnDisplaysOff()
    {
        UIntPtr result;
        IntPtr ok = SendMessageTimeout(
            HWND_BROADCAST,
            WM_SYSCOMMAND,
            new UIntPtr(SC_MONITORPOWER),
            new IntPtr(MONITOR_OFF),
            SMTO_ABORTIFHUNG,
            2000,
            out result);

        if (ok == IntPtr.Zero)
        {
            int error = Marshal.GetLastWin32Error();
            return error == 0 ? 2 : error;
        }

        // Non-zero means at least one top-level window accepted the request.
        return 0;
    }

    private static int WakeDisplays()
    {
        // First, the legacy "monitor on" message. Some newer Windows builds
        // ignore it, but it is harmless and instant when honored.
        UIntPtr ignored;
        SendMessageTimeout(
            HWND_BROADCAST,
            WM_SYSCOMMAND,
            new UIntPtr(SC_MONITORPOWER),
            new IntPtr(MONITOR_ON),
            SMTO_ABORTIFHUNG,
            2000,
            out ignored);

        // Real input is what reliably wakes displays. Nudge the pointer one
        // pixel right and then one pixel back so the cursor ends up unchanged.
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].mi.dx = 1;
        inputs[0].mi.dy = 0;
        inputs[0].mi.dwFlags = MOUSEEVENTF_MOVE;
        inputs[1] = inputs[0];
        inputs[1].mi.dx = -1;

        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length)
        {
            int error = Marshal.GetLastWin32Error();
            return error == 0 ? 4 : error;
        }

        return 0;
    }
}
