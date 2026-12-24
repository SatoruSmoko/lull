using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Management;
using System.Text;
using System.Threading;

// Process listing / details / kill helper for Lull's process manager.
//   list [sampleMs]              -> {"ok":true,"processes":[...]}
//   detail <pid> [sampleMs]      -> {"ok":true,"process":{...}}
//   kill <pid> [protectPid]      -> {"ok":true,"pid":...}
// The executable is a console app launched with a hidden window.
internal static class ProcessHelper
{
    private static readonly HashSet<string> ProtectedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "system", "idle", "registry", "memory compression", "secure system",
        "smss", "csrss", "wininit", "winlogon", "services", "lsass", "lsaiso",
        "fontdrvhost", "dwm", "lull"
    };

    private static readonly HashSet<string> LullNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "lull"
    };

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
                    Console.WriteLine("{\"ok\":true,\"helper\":\"ProcessHelper\"}");
                    return 0;
                case "list":
                    return ListCommand(args);
                case "detail":
                    return DetailCommand(args);
                case "kill":
                    return KillCommand(args);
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
        int sampleMs = 350;
        if (args.Length > 1)
        {
            int parsed;
            if (int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
            {
                sampleMs = parsed;
            }
        }
        if (sampleMs < 50) sampleMs = 50;
        if (sampleMs > 2000) sampleMs = 2000;

        Process[] processes = Process.GetProcesses();
        Dictionary<int, Process> byPid = new Dictionary<int, Process>();
        Dictionary<int, TimeSpan> firstCpu = new Dictionary<int, TimeSpan>();

        foreach (Process p in processes)
        {
            try
            {
                byPid[p.Id] = p;
                try
                {
                    firstCpu[p.Id] = p.TotalProcessorTime;
                }
                catch
                {
                    // Some protected processes do not expose CPU time.
                }
            }
            catch
            {
                try { p.Dispose(); } catch { }
            }
        }

        Stopwatch sw = Stopwatch.StartNew();
        Thread.Sleep(sampleMs);
        double elapsedMs = Math.Max(1.0, sw.Elapsed.TotalMilliseconds);
        int cores = Math.Max(1, Environment.ProcessorCount);

        StringBuilder items = new StringBuilder();
        int count = 0;

        foreach (KeyValuePair<int, Process> pair in byPid)
        {
            Process p = pair.Value;
            try
            {
                string name = SafeName(p);
                double cpuPercent = 0;
                double cpuSeconds = 0;

                try
                {
                    TimeSpan second = p.TotalProcessorTime;
                    cpuSeconds = second.TotalSeconds;
                    TimeSpan firstSample;
                    if (firstCpu.TryGetValue(p.Id, out firstSample))
                    {
                        TimeSpan delta = second - firstSample;
                        cpuPercent = delta.TotalMilliseconds / (elapsedMs * cores) * 100.0;
                        if (cpuPercent < 0) cpuPercent = 0;
                        if (cpuPercent > 100) cpuPercent = 100;
                    }
                }
                catch
                {
                    // Leave CPU at zero when unavailable.
                }

                long memory = 0;
                long privateBytes = 0;
                int threads = 0;
                int handles = 0;
                int sessionId = 0;
                string startTime = null;
                string path = null;

                try { memory = p.WorkingSet64; } catch { }
                try { privateBytes = p.PrivateMemorySize64; } catch { }
                try { threads = p.Threads.Count; } catch { }
                try { handles = p.HandleCount; } catch { }
                try { sessionId = p.SessionId; } catch { }
                try { startTime = IsoTime(p.StartTime); } catch { }
                try { path = p.MainModule.FileName; } catch { }

                bool isProtected = IsProtectedName(name);
                bool isLull = LullNames.Contains(name);
                string protectedReason = isProtected ? ProtectedReason(name) : null;

                StringBuilder o = new StringBuilder();
                bool first = true;
                Field(o, ref first, "pid", p.Id.ToString(CultureInfo.InvariantCulture));
                Field(o, ref first, "name", Quote(name));
                Field(o, ref first, "cpuPercent", Num(Math.Round(cpuPercent, 2)));
                Field(o, ref first, "cpuSeconds", Num(Math.Round(cpuSeconds, 2)));
                Field(o, ref first, "memoryBytes", memory.ToString(CultureInfo.InvariantCulture));
                Field(o, ref first, "privateBytes", privateBytes.ToString(CultureInfo.InvariantCulture));
                Field(o, ref first, "threads", threads.ToString(CultureInfo.InvariantCulture));
                Field(o, ref first, "handles", handles.ToString(CultureInfo.InvariantCulture));
                Field(o, ref first, "startTime", Quote(startTime));
                Field(o, ref first, "sessionId", sessionId.ToString(CultureInfo.InvariantCulture));
                Field(o, ref first, "path", Quote(path));
                Field(o, ref first, "protected", isProtected ? "true" : "false");
                Field(o, ref first, "protectedReason", Quote(protectedReason));
                Field(o, ref first, "isLull", isLull ? "true" : "false");

                if (count > 0) items.Append(',');
                items.Append('{').Append(o).Append('}');
                count++;
            }
            catch
            {
                // Process exited while collecting data.
            }
            finally
            {
                try { p.Dispose(); } catch { }
            }
        }

        StringBuilder result = new StringBuilder();
        result.Append("{\"ok\":true,\"sampledAt\":").Append(Quote(IsoTime(DateTime.UtcNow)));
        result.Append(",\"sampleMs\":").Append(sampleMs.ToString(CultureInfo.InvariantCulture));
        result.Append(",\"logicalProcessors\":").Append(cores.ToString(CultureInfo.InvariantCulture));
        result.Append(",\"processes\":[").Append(items).Append("]}");
        Console.WriteLine(result.ToString());
        return 0;
    }

    private static int DetailCommand(string[] args)
    {
        int pid;
        if (args.Length < 2 || !int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) || pid <= 0)
        {
            WriteError("Invalid process ID.", "invalid");
            return 1;
        }

        int sampleMs = 350;
        if (args.Length > 2)
        {
            int parsed;
            if (int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
            {
                sampleMs = parsed;
            }
        }
        if (sampleMs < 50) sampleMs = 50;
        if (sampleMs > 2000) sampleMs = 2000;

        Process p;
        try
        {
            p = Process.GetProcessById(pid);
        }
        catch (ArgumentException)
        {
            WriteError("Process not found. It may have already exited.", "not_found");
            return 1;
        }

        try
        {
            string name = SafeName(p);
            bool isProtected = IsProtectedName(name);
            bool isLull = LullNames.Contains(name);
            string protectedReason = isProtected ? ProtectedReason(name) : null;

            TimeSpan firstCpu = TimeSpan.Zero;
            bool hasFirstCpu = false;
            try
            {
                firstCpu = p.TotalProcessorTime;
                hasFirstCpu = true;
            }
            catch { }

            Stopwatch sw = Stopwatch.StartNew();
            Thread.Sleep(sampleMs);
            double elapsedMs = Math.Max(1.0, sw.Elapsed.TotalMilliseconds);
            int cores = Math.Max(1, Environment.ProcessorCount);

            double cpuPercent = 0;
            double cpuSeconds = 0;
            try
            {
                p.Refresh();
                TimeSpan secondCpu = p.TotalProcessorTime;
                cpuSeconds = secondCpu.TotalSeconds;
                if (hasFirstCpu)
                {
                    TimeSpan delta = secondCpu - firstCpu;
                    cpuPercent = delta.TotalMilliseconds / (elapsedMs * cores) * 100.0;
                    if (cpuPercent < 0) cpuPercent = 0;
                    if (cpuPercent > 100) cpuPercent = 100;
                }
            }
            catch { }

            long memory = 0;
            long privateBytes = 0;
            long virtualBytes = 0;
            long peakWorkingSet = 0;
            long pagedMemory = 0;
            int threads = 0;
            int handles = 0;
            int sessionId = 0;
            int basePriority = 0;
            bool hasBasePriority = false;
            string startTime = null;
            string priority = null;
            string mainWindowTitle = null;
            bool? responding = null;
            string path = null;
            try { path = p.MainModule.FileName; } catch { }

            try { memory = p.WorkingSet64; } catch { }
            try { privateBytes = p.PrivateMemorySize64; } catch { }
            try { virtualBytes = p.VirtualMemorySize64; } catch { }
            try { peakWorkingSet = p.PeakWorkingSet64; } catch { }
            try { pagedMemory = p.PagedMemorySize64; } catch { }
            try { threads = p.Threads.Count; } catch { }
            try { handles = p.HandleCount; } catch { }
            try { sessionId = p.SessionId; } catch { }
            try { basePriority = p.BasePriority; hasBasePriority = true; } catch { }
            try { startTime = IsoTime(p.StartTime); } catch { }
            try { priority = p.PriorityClass.ToString(); } catch { }
            try
            {
                IntPtr hwnd = p.MainWindowHandle;
                if (hwnd != IntPtr.Zero)
                {
                    mainWindowTitle = p.MainWindowTitle;
                    responding = p.Responding;
                }
            }
            catch { }

            // WMI supplements .NET with parent PID, command line, image path and owner.
            int? parentPid = null;
            string commandLine = null;
            string wmiPath = null;
            string userName = null;
            string userDomain = null;

            try
            {
                string query = "SELECT * FROM Win32_Process WHERE ProcessId = "
                    + pid.ToString(CultureInfo.InvariantCulture);
                using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(query))
                {
                    ManagementObjectCollection results = searcher.Get();
                    foreach (ManagementObject mo in results)
                    {
                        try
                        {
                            try
                            {
                                object parent = mo["ParentProcessId"];
                                if (parent != null) parentPid = Convert.ToInt32(parent, CultureInfo.InvariantCulture);
                            }
                            catch { }
                            try { commandLine = mo["CommandLine"] as string; } catch { }
                            try { wmiPath = mo["ExecutablePath"] as string; } catch { }
                            try
                            {
                                InvokeMethodOptions options = new InvokeMethodOptions();
                                options.Timeout = TimeSpan.FromSeconds(5);
                                ManagementBaseObject outParams = mo.InvokeMethod("GetOwner", null, options);
                                if (outParams != null)
                                {
                                    userName = outParams["User"] as string;
                                    userDomain = outParams["Domain"] as string;
                                }
                            }
                            catch { }
                        }
                        finally
                        {
                            try { mo.Dispose(); } catch { }
                        }
                        break;
                    }
                    try { results.Dispose(); } catch { }
                }
            }
            catch
            {
                // WMI can fail while the process is exiting; .NET data is still useful.
            }

            if (string.IsNullOrEmpty(path)) path = wmiPath;

            string parentName = null;
            if (parentPid.HasValue)
            {
                try
                {
                    using (Process parent = Process.GetProcessById(parentPid.Value))
                    {
                        parentName = SafeName(parent);
                    }
                }
                catch { }
            }

            string user = null;
            if (!string.IsNullOrEmpty(userName))
            {
                user = string.IsNullOrEmpty(userDomain) ? userName : userDomain + "\\" + userName;
            }

            string description = null;
            string companyName = null;
            string productName = null;
            string fileVersion = null;
            if (!string.IsNullOrEmpty(path))
            {
                try
                {
                    FileVersionInfo version = FileVersionInfo.GetVersionInfo(path);
                    description = EmptyToNull(version.FileDescription);
                    companyName = EmptyToNull(version.CompanyName);
                    productName = EmptyToNull(version.ProductName);
                    fileVersion = EmptyToNull(version.FileVersion);
                }
                catch { }
            }

            StringBuilder o = new StringBuilder();
            bool first = true;
            Field(o, ref first, "pid", pid.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "name", Quote(name));
            Field(o, ref first, "description", Quote(description));
            Field(o, ref first, "companyName", Quote(companyName));
            Field(o, ref first, "productName", Quote(productName));
            Field(o, ref first, "fileVersion", Quote(fileVersion));
            Field(o, ref first, "path", Quote(path));
            Field(o, ref first, "commandLine", Quote(commandLine));
            Field(o, ref first, "parentPid", parentPid.HasValue ? parentPid.Value.ToString(CultureInfo.InvariantCulture) : "null");
            Field(o, ref first, "parentName", Quote(parentName));
            Field(o, ref first, "user", Quote(user));
            Field(o, ref first, "sessionId", sessionId.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "startTime", Quote(startTime));
            Field(o, ref first, "cpuPercent", Num(Math.Round(cpuPercent, 2)));
            Field(o, ref first, "cpuSeconds", Num(Math.Round(cpuSeconds, 2)));
            Field(o, ref first, "memoryBytes", memory.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "privateBytes", privateBytes.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "virtualBytes", virtualBytes.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "peakWorkingSetBytes", peakWorkingSet.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "pagedMemoryBytes", pagedMemory.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "threads", threads.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "handles", handles.ToString(CultureInfo.InvariantCulture));
            Field(o, ref first, "basePriority", hasBasePriority ? basePriority.ToString(CultureInfo.InvariantCulture) : "null");
            Field(o, ref first, "priority", Quote(priority));
            Field(o, ref first, "mainWindowTitle", Quote(EmptyToNull(mainWindowTitle)));
            Field(o, ref first, "responding", responding.HasValue ? (responding.Value ? "true" : "false") : "null");
            Field(o, ref first, "protected", isProtected ? "true" : "false");
            Field(o, ref first, "protectedReason", Quote(protectedReason));
            Field(o, ref first, "isLull", isLull ? "true" : "false");

            Console.WriteLine("{\"ok\":true,\"sampledAt\":" + Quote(IsoTime(DateTime.UtcNow)) + ",\"process\":{" + o + "}}");
            return 0;
        }
        finally
        {
            try { p.Dispose(); } catch { }
        }
    }

    private static int KillCommand(string[] args)
    {
        int pid;
        if (args.Length < 2 || !int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) || pid <= 0)
        {
            WriteError("Invalid process ID.", "invalid");
            return 1;
        }

        int protectPid = -1;
        if (args.Length > 2)
        {
            int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out protectPid);
        }

        if (pid == protectPid)
        {
            WriteError("Lull can't end itself here. Use Quit on the Timer screen.", "protected", true);
            return 1;
        }

        Process p;
        try
        {
            p = Process.GetProcessById(pid);
        }
        catch (ArgumentException)
        {
            WriteError("Process not found. It may have already exited.", "not_found");
            return 1;
        }

        try
        {
            string name = SafeName(p);
            if (IsProtectedName(name))
            {
                WriteError(ProtectedReason(name), "protected", true);
                return 1;
            }

            try
            {
                p.Kill();
                try { p.WaitForExit(2500); } catch { }
            }
            catch (Win32Exception ex)
            {
                if (ex.NativeErrorCode == 5)
                {
                    WriteError("Access is denied. Ending this process may require running Lull as administrator.", "denied");
                }
                else
                {
                    WriteError(ex.Message, "error");
                }
                return 1;
            }
            catch (InvalidOperationException)
            {
                WriteError("Process has already exited.", "not_found");
                return 1;
            }

            Console.WriteLine("{\"ok\":true,\"pid\":" + pid.ToString(CultureInfo.InvariantCulture) + ",\"name\":" + Quote(name) + "}");
            return 0;
        }
        finally
        {
            try { p.Dispose(); } catch { }
        }
    }

    private static bool IsProtectedName(string name)
    {
        return !string.IsNullOrEmpty(name) && ProtectedNames.Contains(name);
    }

    private static string ProtectedReason(string name)
    {
        if (LullNames.Contains(name))
        {
            return "Lull can't end itself here. Use Quit on the Timer screen.";
        }
        return "Protected Windows process - ending it could destabilize the PC.";
    }

    private static string EmptyToNull(string value)
    {
        return string.IsNullOrEmpty(value) ? null : value;
    }

    private static string SafeName(Process p)
    {
        try { return p.ProcessName; }
        catch { return "unknown"; }
    }

    private static string IsoTime(DateTime time)
    {
        return time.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
    }

    private static string Num(double value)
    {
        return value.ToString("0.###", CultureInfo.InvariantCulture);
    }

    private static void Field(StringBuilder sb, ref bool first, string key, string jsonValue)
    {
        if (!first) sb.Append(',');
        first = false;
        sb.Append('"').Append(key).Append("\":").Append(jsonValue);
    }

    private static void WriteError(string message, string code)
    {
        WriteError(message, code, false);
    }

    private static void WriteError(string message, string code, bool protectedProcess)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append("{\"ok\":false,\"error\":").Append(Quote(message));
        if (!string.IsNullOrEmpty(code)) sb.Append(",\"code\":").Append(Quote(code));
        if (protectedProcess) sb.Append(",\"protected\":true");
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
