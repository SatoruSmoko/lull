using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

// Display power-state watcher for Lull.
// Subscribes to Windows' GUID_CONSOLE_DISPLAY_STATE power notification and
// writes one JSON line per report to stdout:
//   {"event":"display","state":"on|off|dimmed","value":1,"at":"..."}
// Windows delivers the current state immediately after registering and again
// whenever the console display state changes.
//   --check   verify the helper starts and exit
// stdin EOF (parent closed the pipe) exits cleanly.
internal static class DisplayState
{
    private const uint WM_POWERBROADCAST = 0x0218;
    private const uint PBT_POWERSETTINGCHANGE = 0x8013;
    private const uint DEVICE_NOTIFY_WINDOW_HANDLE = 0x00000000;
    private const int HWND_MESSAGE = -3;
    private const uint WM_CLOSE = 0x0010;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASSEX
    {
        public uint cbSize;
        public uint style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POWERBROADCAST_SETTING
    {
        public Guid PowerSetting;
        public uint DataLength;
        public byte Data;
    }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateWindowEx(
        uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle,
        int x, int y, int w, int h, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);

    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr DefWindowProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr RegisterPowerSettingNotification(IntPtr hRecipient, ref Guid PowerSettingGuid, uint Flags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterPowerSettingNotification(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern void PostQuitMessage(int nExitCode);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    private static readonly Guid GUID_CONSOLE_DISPLAY_STATE = new Guid("6fe69556-704a-47a0-8f24-c28d936fda47");
    private static WndProcDelegate _wndProc;
    private static IntPtr _hwnd = IntPtr.Zero;

    private static void EmitDisplay(byte value)
    {
        string state;
        switch (value)
        {
            case 0: state = "off"; break;
            case 1: state = "on"; break;
            case 2: state = "dimmed"; break;
            default: state = "unknown"; break;
        }
        string at = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
        Console.WriteLine("{\"event\":\"display\",\"state\":\"" + state + "\",\"value\":" + value + ",\"at\":\"" + at + "\"}");
        Console.Out.Flush();
    }

    private static void EmitError(string code, int detail)
    {
        Console.WriteLine("{\"event\":\"error\",\"code\":\"" + code + "\",\"detail\":" + detail + "}");
        Console.Out.Flush();
    }

    private static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        if (msg == WM_POWERBROADCAST && (uint)wParam == PBT_POWERSETTINGCHANGE)
        {
            POWERBROADCAST_SETTING setting = (POWERBROADCAST_SETTING)Marshal.PtrToStructure(lParam, typeof(POWERBROADCAST_SETTING));
            if (setting.PowerSetting == GUID_CONSOLE_DISPLAY_STATE && setting.DataLength >= 4)
            {
                EmitDisplay(setting.Data);
            }
        }
        else if (msg == WM_CLOSE)
        {
            PostQuitMessage(0);
            return IntPtr.Zero;
        }
        return DefWindowProc(hWnd, msg, wParam, lParam);
    }

    private static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--check")
        {
            Console.WriteLine("DisplayState helper ready");
            return 0;
        }

        _wndProc = WndProc;
        IntPtr hInstance = GetModuleHandle(null);
        WNDCLASSEX wc = new WNDCLASSEX();
        wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
        wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc);
        wc.hInstance = hInstance;
        wc.lpszClassName = "LullDisplayStateWatcher";

        ushort atom = RegisterClassEx(ref wc);
        if (atom == 0)
        {
            EmitError("register_class_failed", Marshal.GetLastWin32Error());
            return 1;
        }

        _hwnd = CreateWindowEx(0, wc.lpszClassName, "LullDisplayStateWatcher", 0, 0, 0, 0, 0,
            new IntPtr(HWND_MESSAGE), IntPtr.Zero, hInstance, IntPtr.Zero);
        if (_hwnd == IntPtr.Zero)
        {
            EmitError("create_window_failed", Marshal.GetLastWin32Error());
            return 1;
        }

        Guid displayGuid = GUID_CONSOLE_DISPLAY_STATE;
        IntPtr notify = RegisterPowerSettingNotification(_hwnd, ref displayGuid, DEVICE_NOTIFY_WINDOW_HANDLE);
        if (notify == IntPtr.Zero)
        {
            EmitError("register_notification_failed", Marshal.GetLastWin32Error());
            DestroyWindow(_hwnd);
            _hwnd = IntPtr.Zero;
            return 1;
        }

        // Exit cleanly if the parent process closes our stdin pipe.
        Thread inputThread = new Thread(() =>
        {
            try
            {
                while (Console.In.ReadLine() != null) { }
            }
            catch
            {
                // Ignore broken pipe and exit anyway.
            }
            if (_hwnd != IntPtr.Zero)
            {
                PostMessage(_hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            }
        });
        inputThread.IsBackground = true;
        inputThread.Start();

        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }

        UnregisterPowerSettingNotification(notify);
        if (_hwnd != IntPtr.Zero)
        {
            DestroyWindow(_hwnd);
            _hwnd = IntPtr.Zero;
        }
        return 0;
    }
}
