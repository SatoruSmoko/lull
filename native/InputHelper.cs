using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Persistent input helper for Lull's phone remote.
//
// Reads one command per line from stdin ("move", "click", "wheel", "text",
// "key", ...) and injects the corresponding mouse/keyboard input with
// SendInput. Each command gets a JSON one-line reply on stdout.
internal static class InputHelper
{
    private const uint INPUT_MOUSE = 0;
    private const uint INPUT_KEYBOARD = 1;

    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_HWHEEL = 0x1000;

    private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;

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

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)]
        public MOUSEINPUT mi;
        [FieldOffset(0)]
        public KEYBDINPUT ki;
        [FieldOffset(0)]
        public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint uCode, uint uMapType);

    private static int Main(string[] args)
    {
        try
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
        }
        catch
        {
            // Encoding setup can fail if the host has no console; the default is fine.
        }

        if (args.Length > 0 && args[0] == "--check")
        {
            Console.WriteLine("InputHelper ready (mouse/keyboard)");
            return 0;
        }

        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;

            try
            {
                Execute(line);
                Console.WriteLine("{\"ok\":true}");
            }
            catch (Exception error)
            {
                Console.WriteLine("{\"ok\":false,\"error\":\"" + EscapeJson(error.Message) + "\"}");
            }
            Console.Out.Flush();
        }
        return 0;
    }

    private static void Execute(string line)
    {
        string command;
        string rest;
        SplitFirst(line, out command, out rest);

        switch (command)
        {
            case "move":
                ExecuteMove(rest);
                return;
            case "click":
                ExecuteClick(rest);
                return;
            case "down":
                ExecuteButton(rest, true);
                return;
            case "up":
                ExecuteButton(rest, false);
                return;
            case "wheel":
                ExecuteWheel(rest, MOUSEEVENTF_WHEEL);
                return;
            case "hwheel":
                ExecuteWheel(rest, MOUSEEVENTF_HWHEEL);
                return;
            case "text":
                ExecuteText(rest);
                return;
            case "key":
                ExecuteKey(rest);
                return;
            default:
                throw new ArgumentException("Unknown input command.");
        }
    }

    private static void SplitFirst(string line, out string first, out string rest)
    {
        int index = line.IndexOf(' ');
        if (index < 0)
        {
            first = line;
            rest = string.Empty;
        }
        else
        {
            first = line.Substring(0, index);
            rest = line.Substring(index + 1).Trim();
        }
    }

    private static int ParseInt(string value, string label, int min, int max)
    {
        int parsed;
        if (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
        {
            throw new ArgumentException("Invalid " + label + ".");
        }
        if (parsed < min || parsed > max)
        {
            throw new ArgumentException(label + " is out of range.");
        }
        return parsed;
    }

    private static void ExecuteMove(string rest)
    {
        string[] parts = rest.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length != 2) throw new ArgumentException("move needs dx and dy.");
        int dx = ParseInt(parts[0], "dx", -4096, 4096);
        int dy = ParseInt(parts[1], "dy", -4096, 4096);
        if (dx == 0 && dy == 0) return;

        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.dx = dx;
        inputs[0].u.mi.dy = dy;
        inputs[0].u.mi.dwFlags = MOUSEEVENTF_MOVE;
        Send(inputs);
    }

    private static uint ButtonDownFlag(string button)
    {
        switch (button)
        {
            case "left": return MOUSEEVENTF_LEFTDOWN;
            case "right": return MOUSEEVENTF_RIGHTDOWN;
            case "middle": return MOUSEEVENTF_MIDDLEDOWN;
            default: throw new ArgumentException("Unknown mouse button.");
        }
    }

    private static uint ButtonUpFlag(string button)
    {
        switch (button)
        {
            case "left": return MOUSEEVENTF_LEFTUP;
            case "right": return MOUSEEVENTF_RIGHTUP;
            case "middle": return MOUSEEVENTF_MIDDLEUP;
            default: throw new ArgumentException("Unknown mouse button.");
        }
    }

    private static void ExecuteClick(string rest)
    {
        string[] parts = rest.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length < 1 || parts.Length > 2) throw new ArgumentException("click needs a button.");
        string button = parts[0].ToLowerInvariant();
        int count = parts.Length == 2 ? ParseInt(parts[1], "count", 1, 3) : 1;
        uint down = ButtonDownFlag(button);
        uint up = ButtonUpFlag(button);

        for (int i = 0; i < count; i++)
        {
            if (i > 0) Thread.Sleep(55);
            SendMouseButton(down);
            Thread.Sleep(12);
            SendMouseButton(up);
        }
    }

    private static void ExecuteButton(string rest, bool down)
    {
        string button = rest.Trim().ToLowerInvariant();
        uint flag = down ? ButtonDownFlag(button) : ButtonUpFlag(button);
        SendMouseButton(flag);
    }

    private static void SendMouseButton(uint flag)
    {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.dwFlags = flag;
        Send(inputs);
    }

    private static void ExecuteWheel(string rest, uint flag)
    {
        int delta = ParseInt(rest.Trim(), "delta", -12000, 12000);
        if (delta == 0) return;

        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.mouseData = unchecked((uint)delta);
        inputs[0].u.mi.dwFlags = flag;
        Send(inputs);
    }

    private static void ExecuteText(string rest)
    {
        byte[] bytes = Convert.FromBase64String(rest.Trim());
        string text = Encoding.UTF8.GetString(bytes);
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (c == '\r')
            {
                if (i + 1 < text.Length && text[i + 1] == '\n') continue;
                SendVirtualKey(0x0D, false);
                continue;
            }
            if (c == '\n')
            {
                SendVirtualKey(0x0D, false);
                continue;
            }
            if (c == '\t')
            {
                SendVirtualKey(0x09, false);
                continue;
            }
            SendUnicodeChar(c);
        }
    }

    private static void SendUnicodeChar(char c)
    {
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].u.ki.wVk = 0;
        inputs[0].u.ki.wScan = (ushort)c;
        inputs[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
        inputs[1] = inputs[0];
        inputs[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        Send(inputs);
    }

    private static void ExecuteKey(string rest)
    {
        string combo = rest.Trim().ToLowerInvariant();
        if (combo.Length == 0) throw new ArgumentException("key needs a key name.");

        string[] rawParts = combo.Split('+');
        string[] parts = new string[rawParts.Length];
        int count = 0;
        for (int i = 0; i < rawParts.Length; i++)
        {
            string part = rawParts[i].Trim();
            if (part.Length > 0) parts[count++] = part;
        }
        if (count == 0) throw new ArgumentException("key needs a key name.");

        ushort[] modifiers = new ushort[4];
        int modifierCount = 0;
        for (int i = 0; i < count - 1; i++)
        {
            ushort vk = ModifierVirtualKey(parts[i]);
            if (vk == 0) throw new ArgumentException("Unknown modifier: " + parts[i]);
            if (modifierCount >= modifiers.Length) throw new ArgumentException("Too many modifiers.");
            modifiers[modifierCount++] = vk;
        }

        ushort key = ParseVirtualKey(parts[count - 1]);
        if (key == 0) throw new ArgumentException("Unknown key: " + parts[count - 1]);

        bool extended = IsExtendedKey(key);
        INPUT[] inputs = new INPUT[(modifierCount * 2) + 2];
        int index = 0;

        for (int i = 0; i < modifierCount; i++)
        {
            inputs[index++] = KeyInput(modifiers[i], 0, IsExtendedKey(modifiers[i]));
        }

        inputs[index++] = KeyInput(key, 0, extended);
        inputs[index] = KeyInput(key, KEYEVENTF_KEYUP, extended);

        for (int i = modifierCount - 1; i >= 0; i--)
        {
            inputs[++index] = KeyInput(modifiers[i], KEYEVENTF_KEYUP, IsExtendedKey(modifiers[i]));
        }

        Send(inputs);
    }

    private static void SendVirtualKey(ushort vk, bool keyUp)
    {
        INPUT[] inputs = new INPUT[1];
        inputs[0] = KeyInput(vk, keyUp ? KEYEVENTF_KEYUP : 0, IsExtendedKey(vk));
        Send(inputs);
    }

    private static INPUT KeyInput(ushort vk, uint extraFlags, bool extended)
    {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.u.ki.wVk = vk;
        input.u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        uint flags = extraFlags;
        if (extended) flags |= KEYEVENTF_EXTENDEDKEY;
        input.u.ki.dwFlags = flags;
        return input;
    }

    private static ushort ModifierVirtualKey(string name)
    {
        switch (name)
        {
            case "ctrl":
            case "control": return 0x11;
            case "alt": return 0x12;
            case "shift": return 0x10;
            case "win":
            case "windows": return 0x5B;
            default: return 0;
        }
    }

    private static ushort ParseVirtualKey(string name)
    {
        switch (name)
        {
            case "enter":
            case "return": return 0x0D;
            case "backspace":
            case "back": return 0x08;
            case "tab": return 0x09;
            case "esc":
            case "escape": return 0x1B;
            case "space": return 0x20;
            case "delete":
            case "del": return 0x2E;
            case "insert":
            case "ins": return 0x2D;
            case "home": return 0x24;
            case "end": return 0x23;
            case "pageup":
            case "pgup": return 0x21;
            case "pagedown":
            case "pgdn": return 0x22;
            case "left":
            case "arrowleft": return 0x25;
            case "up":
            case "arrowup": return 0x26;
            case "right":
            case "arrowright": return 0x27;
            case "down":
            case "arrowdown": return 0x28;
            case "capslock": return 0x14;
            case "printscreen": return 0x2C;
            case "pause": return 0x13;
            case "ctrl":
            case "control": return 0x11;
            case "alt": return 0x12;
            case "shift": return 0x10;
            case "win":
            case "windows": return 0x5B;
        }

        if (name.Length >= 2 && name.Length <= 3 && name[0] == 'f')
        {
            int number;
            if (int.TryParse(name.Substring(1), NumberStyles.Integer, CultureInfo.InvariantCulture, out number) &&
                number >= 1 && number <= 24)
            {
                return (ushort)(0x70 + number - 1);
            }
        }

        if (name.Length == 1)
        {
            char c = char.ToUpperInvariant(name[0]);
            if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
            {
                return (ushort)c;
            }
        }

        return 0;
    }

    private static bool IsExtendedKey(ushort vk)
    {
        return vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 ||
               vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 ||
               vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x2C;
    }

    private static void Send(INPUT[] inputs)
    {
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length)
        {
            int error = Marshal.GetLastWin32Error();
            throw new InvalidOperationException("SendInput failed (error " + error + ").");
        }
    }

    private static string EscapeJson(string value)
    {
        if (value == null) return string.Empty;
        StringBuilder builder = new StringBuilder(value.Length);
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == '\\') builder.Append("\\\\");
            else if (c == '"') builder.Append("\\\"");
            else if (c == '\n' || c == '\r' || c == '\t') builder.Append(' ');
            else if (c < ' ') builder.Append(' ');
            else builder.Append(c);
        }
        return builder.ToString();
    }
}
