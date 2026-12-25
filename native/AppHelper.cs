using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// Start Menu app discovery / icon / process snapshot / launch helper for
// Lull's phone remote Desktop tab.
//   list [root]          -> {"ok":true,"apps":[{"id","name","folder","match":[...],"shortcut","icon"}]}
//   processes            -> {"ok":true,"names":["explorer",...]}
//   open <shortcutPath>  -> {"ok":true}
//   capture              -> {"ok":true,"image":"data:image/jpeg;base64,...","width","height","capturedAt"}
//   --check              -> {"ok":true,"helper":"AppHelper"}
internal static class AppHelper
{
    private const uint SHGFI_ICON = 0x000000100;
    private const uint SHGFI_LARGEICON = 0x000000000;
    private const int SM_XVIRTUALSCREEN = 76;
    private const int SM_YVIRTUALSCREEN = 77;
    private const int SM_CXVIRTUALSCREEN = 78;
    private const int SM_CYVIRTUALSCREEN = 79;
    private const int MaxCaptureDimension = 1600;
    private const int MaxJpegBytes = 1100000;

    private static readonly HashSet<string> AllowedExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        ".exe", ".com", ".bat", ".cmd"
    };

    // System host executables that show up for settings/config entries rather
    // than standalone applications.
    private static readonly HashSet<string> BlockedHosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "rundll32.exe", "msiexec.exe", "regsvr32.exe", "wscript.exe", "cscript.exe", "mshta.exe"
    };

    private static readonly Regex UninstallName = new Regex(
        @"(^|\b)(uninstall|uninstaller)\b|^\s*install\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static readonly Regex UninstallTarget = new Regex(
        @"(^|[._\-\s])(unins\d*|uninstall|uninstaller|uninst)([._\-\s]|$)|\.uninstall\.",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct SHFILEINFO
    {
        public IntPtr hIcon;
        public int iIcon;
        public uint dwAttributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szDisplayName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)]
        public string szTypeName;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr SHGetFileInfo(string pszPath, uint dwFileAttributes, ref SHFILEINFO psfi, uint cbFileInfo, uint uFlags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    private sealed class AppEntry
    {
        public string Id;
        public string Name;
        public string Folder;
        public string Shortcut;
        public List<string> Match;
        public string Icon;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);

            if (args.Length == 0)
            {
                WriteError("Missing command.", "invalid");
                return 1;
            }

            switch (args[0])
            {
                case "--check":
                    Console.WriteLine("{\"ok\":true,\"helper\":\"AppHelper\"}");
                    return 0;
                case "list":
                    return ListCommand(args);
                case "processes":
                    return ProcessesCommand();
                case "open":
                    return OpenCommand(args);
                case "capture":
                    return CaptureCommand();
                default:
                    WriteError("Unknown command.", "invalid");
                    return 1;
            }
        }
        catch (Exception ex)
        {
            WriteError(ex.Message, "error");
            return 1;
        }
    }

    private static int ListCommand(string[] args)
    {
        List<string> roots = new List<string>();
        if (args.Length > 1 && !string.IsNullOrWhiteSpace(args[1]))
        {
            roots.Add(args[1]);
        }
        else
        {
            string userPrograms = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            string commonPrograms = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
            if (!string.IsNullOrEmpty(userPrograms)) roots.Add(userPrograms);
            if (!string.IsNullOrEmpty(commonPrograms) &&
                !string.Equals(commonPrograms, userPrograms, StringComparison.OrdinalIgnoreCase))
            {
                roots.Add(commonPrograms);
            }
        }

        Type shellType = null;
        object shell = null;
        try
        {
            shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType != null) shell = Activator.CreateInstance(shellType);
        }
        catch
        {
            shell = null;
        }

        Dictionary<string, AppEntry> byKey = new Dictionary<string, AppEntry>(StringComparer.Ordinal);

        foreach (string rootArg in roots)
        {
            string root;
            try
            {
                if (string.IsNullOrWhiteSpace(rootArg) || !Directory.Exists(rootArg)) continue;
                root = Path.GetFullPath(rootArg).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }
            catch
            {
                continue;
            }

            foreach (string file in EnumerateFilesSafe(root))
            {
                try
                {
                    string ext = Path.GetExtension(file);
                    if (string.Equals(ext, ".lnk", StringComparison.OrdinalIgnoreCase))
                    {
                        AddShortcut(file, root, shell, byKey);
                    }
                    else if (string.Equals(ext, ".appref-ms", StringComparison.OrdinalIgnoreCase))
                    {
                        AddAppRef(file, root, byKey);
                    }
                }
                catch
                {
                    // Skip malformed or unreadable shortcuts.
                }
            }
        }

        List<AppEntry> apps = new List<AppEntry>(byKey.Values);
        apps.Sort(delegate(AppEntry a, AppEntry b)
        {
            int c = StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name);
            if (c != 0) return c;
            c = StringComparer.OrdinalIgnoreCase.Compare(a.Folder, b.Folder);
            if (c != 0) return c;
            return StringComparer.Ordinal.Compare(a.Id, b.Id);
        });

        StringBuilder sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"apps\":[");
        bool firstApp = true;
        foreach (AppEntry app in apps)
        {
            if (!firstApp) sb.Append(',');
            firstApp = false;

            StringBuilder matches = new StringBuilder();
            matches.Append('[');
            for (int i = 0; i < app.Match.Count; i++)
            {
                if (i > 0) matches.Append(',');
                matches.Append(Quote(app.Match[i]));
            }
            matches.Append(']');

            sb.Append('{');
            bool first = true;
            Field(sb, ref first, "id", Quote(app.Id));
            Field(sb, ref first, "name", Quote(app.Name));
            Field(sb, ref first, "folder", Quote(app.Folder));
            Field(sb, ref first, "match", matches.ToString());
            Field(sb, ref first, "shortcut", Quote(app.Shortcut));
            Field(sb, ref first, "icon", Quote(app.Icon));
            sb.Append('}');
        }
        sb.Append("]}");
        Console.WriteLine(sb.ToString());
        return 0;
    }

    private static void AddShortcut(string shortcutPath, string root, object shell, Dictionary<string, AppEntry> byKey)
    {
        string name = Path.GetFileNameWithoutExtension(shortcutPath);
        if (string.IsNullOrEmpty(name)) return;
        name = name.Trim();
        if (name.Length == 0 || UninstallName.IsMatch(name)) return;

        if (shell == null) return;

        string target = "";
        string arguments = "";
        Type shellType = shell.GetType();
        object shortcut = shellType.InvokeMember(
            "CreateShortcut",
            BindingFlags.InvokeMethod,
            null,
            shell,
            new object[] { shortcutPath });
        if (shortcut == null) return;

        Type shortcutType = shortcut.GetType();
        target = Convert.ToString(shortcutType.InvokeMember("TargetPath", BindingFlags.GetProperty, null, shortcut, null)) ?? "";
        arguments = Convert.ToString(shortcutType.InvokeMember("Arguments", BindingFlags.GetProperty, null, shortcut, null)) ?? "";

        target = ExpandTarget(target);
        arguments = arguments.Trim();
        if (arguments.IndexOf("-taskbar-tab", StringComparison.OrdinalIgnoreCase) >= 0) return;

        string key;
        string matchName;

        if (target.Length == 0)
        {
            // Shell namespace shortcuts such as File Explorer have no file target.
            if (name.Equals("File Explorer", StringComparison.OrdinalIgnoreCase))
            {
                key = "special:file-explorer";
                matchName = "explorer";
            }
            else
            {
                return;
            }
        }
        else
        {
            string targetPath = ResolvePath(target, shortcutPath);
            string targetExt = Path.GetExtension(targetPath);
            if (string.Equals(targetExt, ".msc", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(targetExt, ".cpl", StringComparison.OrdinalIgnoreCase))
            {
                if (!File.Exists(targetPath)) return;
                key = targetPath.ToLowerInvariant() + "\0" + arguments;
                matchName = string.Equals(targetExt, ".msc", StringComparison.OrdinalIgnoreCase) ? "mmc" : "control";
            }
            else
            {
                if (!AllowedExtensions.Contains(targetExt)) return;
                if (!File.Exists(targetPath)) return;

                string baseName = Path.GetFileName(targetPath);
                if (BlockedHosts.Contains(baseName)) return;
                if (UninstallTarget.IsMatch(Path.GetFileNameWithoutExtension(baseName))) return;
                if (string.Equals(baseName, "explorer.exe", StringComparison.OrdinalIgnoreCase)) return;

                key = targetPath.ToLowerInvariant() + "\0" + arguments;
                if (string.Equals(targetExt, ".bat", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(targetExt, ".cmd", StringComparison.OrdinalIgnoreCase))
                {
                    matchName = "cmd";
                }
                else
                {
                    matchName = Path.GetFileNameWithoutExtension(targetPath).ToLowerInvariant();
                }
            }
        }

        if (matchName.Length == 0 || byKey.ContainsKey(key)) return;

        List<string> matches = new List<string>();
        matches.Add(matchName);
        if (matchName == "git-bash") matches.Add("mintty");

        AppEntry entry = new AppEntry();
        entry.Id = ComputeId(key);
        entry.Name = name;
        entry.Folder = RelativeFolder(root, shortcutPath);
        entry.Shortcut = shortcutPath;
        entry.Match = matches;
        entry.Icon = ExtractIconDataUrl(shortcutPath);
        byKey[key] = entry;
    }

    private static void AddAppRef(string file, string root, Dictionary<string, AppEntry> byKey)
    {
        string name = Path.GetFileNameWithoutExtension(file);
        if (string.IsNullOrEmpty(name)) return;
        name = name.Trim();
        if (name.Length == 0 || UninstallName.IsMatch(name)) return;

        string key = "appref:" + file.ToLowerInvariant();
        if (byKey.ContainsKey(key)) return;

        string matchName = name.ToLowerInvariant();
        if (matchName.Length == 0) return;

        AppEntry entry = new AppEntry();
        entry.Id = ComputeId(key);
        entry.Name = name;
        entry.Folder = RelativeFolder(root, file);
        entry.Shortcut = file;
        entry.Match = new List<string> { matchName };
        entry.Icon = ExtractIconDataUrl(file);
        byKey[key] = entry;
    }

    private static int ProcessesCommand()
    {
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Process[] processes = Process.GetProcesses();
        foreach (Process process in processes)
        {
            try
            {
                string processName = process.ProcessName;
                if (!string.IsNullOrEmpty(processName)) names.Add(processName.ToLowerInvariant());
            }
            catch
            {
                // Process may have exited or be inaccessible.
            }
            finally
            {
                try { process.Dispose(); } catch { }
            }
        }

        List<string> sorted = new List<string>(names);
        sorted.Sort(StringComparer.Ordinal);

        StringBuilder sb = new StringBuilder();
        sb.Append("{\"ok\":true,\"names\":[");
        for (int i = 0; i < sorted.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(Quote(sorted[i]));
        }
        sb.Append("]}");
        Console.WriteLine(sb.ToString());
        return 0;
    }

    private static int OpenCommand(string[] args)
    {
        if (args.Length < 2 || string.IsNullOrWhiteSpace(args[1]))
        {
            WriteError("Missing shortcut path.", "invalid");
            return 1;
        }

        string shortcutPath = args[1];
        if (!File.Exists(shortcutPath))
        {
            WriteError("That app shortcut no longer exists.", "not_found");
            return 1;
        }

        string ext = Path.GetExtension(shortcutPath);
        if (!string.Equals(ext, ".lnk", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(ext, ".appref-ms", StringComparison.OrdinalIgnoreCase))
        {
            WriteError("Unsupported app shortcut.", "invalid");
            return 1;
        }

        try
        {
            ProcessStartInfo startInfo = new ProcessStartInfo();
            startInfo.FileName = shortcutPath;
            startInfo.UseShellExecute = true;
            Process.Start(startInfo);
            Console.WriteLine("{\"ok\":true}");
            return 0;
        }
        catch (Exception ex)
        {
            WriteError("Couldn't open the app: " + ex.Message, "launch_failed");
            return 1;
        }
    }

    private static int CaptureCommand()
    {
        try
        {
            EnableDpiAwareness();
            int left = GetSystemMetrics(SM_XVIRTUALSCREEN);
            int top = GetSystemMetrics(SM_YVIRTUALSCREEN);
            int screenWidth = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            int screenHeight = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if (screenWidth <= 0 || screenHeight <= 0)
            {
                WriteError("No display is available to capture.", "capture_failed");
                return 1;
            }

            double scale = 1.0;
            int largest = Math.Max(screenWidth, screenHeight);
            if (largest > MaxCaptureDimension)
            {
                scale = (double)MaxCaptureDimension / largest;
            }
            int outWidth = Math.Max(1, (int)Math.Round(screenWidth * scale));
            int outHeight = Math.Max(1, (int)Math.Round(screenHeight * scale));

            byte[] jpeg = null;
            using (Bitmap shot = new Bitmap(screenWidth, screenHeight, PixelFormat.Format24bppRgb))
            {
                using (Graphics capture = Graphics.FromImage(shot))
                {
                    capture.CopyFromScreen(
                        left,
                        top,
                        0,
                        0,
                        new Size(screenWidth, screenHeight),
                        CopyPixelOperation.SourceCopy);
                }

                using (Bitmap output = new Bitmap(outWidth, outHeight, PixelFormat.Format24bppRgb))
                {
                    using (Graphics resized = Graphics.FromImage(output))
                    {
                        resized.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        resized.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        resized.SmoothingMode = SmoothingMode.HighQuality;
                        resized.CompositingQuality = CompositingQuality.HighQuality;
                        resized.DrawImage(shot, new Rectangle(0, 0, outWidth, outHeight));
                    }

                    int[] qualities = new int[] { 72, 60, 48, 36 };
                    foreach (int quality in qualities)
                    {
                        jpeg = EncodeJpeg(output, quality);
                        if (jpeg != null && jpeg.Length <= MaxJpegBytes) break;
                        jpeg = null;
                    }
                }
            }

            if (jpeg == null)
            {
                WriteError("The desktop snapshot is too large to send.", "capture_failed");
                return 1;
            }

            StringBuilder sb = new StringBuilder(jpeg.Length * 2 + 256);
            sb.Append("{\"ok\":true,\"image\":\"data:image/jpeg;base64,");
            sb.Append(Convert.ToBase64String(jpeg));
            sb.Append("\",\"width\":").Append(outWidth.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"height\":").Append(outHeight.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"sourceWidth\":").Append(screenWidth.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"sourceHeight\":").Append(screenHeight.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"capturedAt\":").Append(Quote(DateTimeOffset.UtcNow.ToString("o", CultureInfo.InvariantCulture)));
            sb.Append('}');
            Console.WriteLine(sb.ToString());
            return 0;
        }
        catch (Exception ex)
        {
            WriteError("Couldn't capture the desktop: " + ex.Message, "capture_failed");
            return 1;
        }
    }

    private static void EnableDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch
        {
            // Older Windows versions do not have SetProcessDpiAwarenessContext.
        }
        try { SetProcessDPIAware(); } catch { }
    }

    private static byte[] EncodeJpeg(Bitmap bitmap, int quality)
    {
        ImageCodecInfo encoder = null;
        foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders())
        {
            if (string.Equals(codec.MimeType, "image/jpeg", StringComparison.OrdinalIgnoreCase))
            {
                encoder = codec;
                break;
            }
        }
        if (encoder == null) return null;

        using (EncoderParameters parameters = new EncoderParameters(1))
        using (MemoryStream stream = new MemoryStream())
        {
            parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
            bitmap.Save(stream, encoder, parameters);
            return stream.ToArray();
        }
    }

    private static IEnumerable<string> EnumerateFilesSafe(string root)
    {
        Stack<string> pending = new Stack<string>();
        pending.Push(root);
        while (pending.Count > 0)
        {
            string directory = pending.Pop();
            string[] files;
            try { files = Directory.GetFiles(directory); }
            catch { files = new string[0]; }
            foreach (string file in files) yield return file;

            string[] subdirectories;
            try { subdirectories = Directory.GetDirectories(directory); }
            catch { subdirectories = new string[0]; }
            foreach (string subdirectory in subdirectories) pending.Push(subdirectory);
        }
    }

    private static string ExpandTarget(string value)
    {
        if (value == null) return "";
        string expanded = Environment.ExpandEnvironmentVariables(value.Trim());
        if (expanded.Length >= 2 && expanded[0] == '"' && expanded[expanded.Length - 1] == '"')
        {
            expanded = expanded.Substring(1, expanded.Length - 2);
        }
        return expanded.Trim();
    }

    private static string ResolvePath(string target, string shortcutPath)
    {
        target = ExpandTarget(target);
        if (target.Length == 0) return "";
        try
        {
            if (!Path.IsPathRooted(target))
            {
                string directory = Path.GetDirectoryName(shortcutPath) ?? "";
                string candidate = Path.GetFullPath(Path.Combine(directory, target));
                if (File.Exists(candidate)) return candidate;
            }
            return Path.GetFullPath(target);
        }
        catch
        {
            return target;
        }
    }

    private static string RelativeFolder(string root, string file)
    {
        string directory;
        try { directory = Path.GetDirectoryName(Path.GetFullPath(file)) ?? ""; }
        catch { return ""; }
        if (directory.Length <= root.Length) return "";
        string relative = directory.Substring(root.Length).TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        return relative.Replace(Path.AltDirectorySeparatorChar, Path.DirectorySeparatorChar);
    }

    private static string ComputeId(string key)
    {
        using (SHA256 sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(key));
            StringBuilder sb = new StringBuilder(12);
            for (int i = 0; i < 6; i++)
            {
                sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }
    }

    private static string ExtractIconDataUrl(string path)
    {
        IntPtr iconHandle = IntPtr.Zero;
        try
        {
            SHFILEINFO info = new SHFILEINFO();
            uint size = (uint)Marshal.SizeOf(typeof(SHFILEINFO));
            IntPtr result = SHGetFileInfo(path, 0, ref info, size, SHGFI_ICON | SHGFI_LARGEICON);
            if (result == IntPtr.Zero || info.hIcon == IntPtr.Zero) return null;
            iconHandle = info.hIcon;

            using (Icon icon = Icon.FromHandle(iconHandle))
            using (Bitmap bitmap = new Bitmap(32, 32, PixelFormat.Format32bppArgb))
            {
                using (Graphics graphics = Graphics.FromImage(bitmap))
                {
                    graphics.Clear(Color.Transparent);
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.SmoothingMode = SmoothingMode.HighQuality;
                    graphics.DrawIcon(icon, new Rectangle(0, 0, 32, 32));
                }

                using (MemoryStream stream = new MemoryStream())
                {
                    bitmap.Save(stream, ImageFormat.Png);
                    return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
                }
            }
        }
        catch
        {
            return null;
        }
        finally
        {
            if (iconHandle != IntPtr.Zero)
            {
                try { DestroyIcon(iconHandle); } catch { }
            }
        }
    }

    private static void Field(StringBuilder sb, ref bool first, string key, string jsonValue)
    {
        if (!first) sb.Append(',');
        first = false;
        sb.Append('"').Append(key).Append("\":").Append(jsonValue);
    }

    private static void WriteError(string message, string code)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append("{\"ok\":false,\"error\":").Append(Quote(message));
        if (!string.IsNullOrEmpty(code)) sb.Append(",\"code\":").Append(Quote(code));
        sb.Append('}');
        Console.WriteLine(sb.ToString());
    }

    private static string Quote(string value)
    {
        if (value == null) return "null";
        StringBuilder sb = new StringBuilder(value.Length + 8);
        sb.Append('"');
        foreach (char c in value)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < ' ')
                    {
                        sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    }
                    else
                    {
                        sb.Append(c);
                    }
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }
}
