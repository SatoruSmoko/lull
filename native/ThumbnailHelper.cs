using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;

// Thumbnail helper for Lull's phone Files grid.
//   thumb <path> [size]  -> {"ok":true,"image":"data:image/jpeg;base64,...","width":W,"height":H}
//   --check              -> {"ok":true,"helper":"ThumbnailHelper"}
// Uses the Windows Shell thumbnail provider (IShellItemImageFactory), which
// covers images and video files that have a registered thumbnail handler.
internal static class ThumbnailHelper
{
    [StructLayout(LayoutKind.Sequential)]
    private struct SIZE
    {
        public int cx;
        public int cy;
    }

    [Flags]
    private enum SIIGBF : uint
    {
        ResizeToFit = 0x00000000,
        BiggerSizeOk = 0x00000001,
        MemoryOnly = 0x00000002,
        IconOnly = 0x00000004,
        ThumbnailOnly = 0x00000008,
        InCacheOnly = 0x00000010,
        CropToSquare = 0x00000200,
        WideThumbnails = 0x00000400,
        IconBackground = 0x00000800,
        ScaleUp = 0x00000100
    }

    [ComImport]
    [Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItemImageFactory
    {
        [PreserveSig]
        int GetImage(SIZE size, SIIGBF flags, out IntPtr phbm);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(
        [MarshalAs(UnmanagedType.LPWStr)] string pszPath,
        IntPtr pbc,
        [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern bool DeleteObject(IntPtr hObject);

    private static readonly Color Background = Color.FromArgb(13, 18, 29);

    private static string JsonEscape(string value)
    {
        if (value == null) return "";
        return value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
    }

    private static void EmitError(string message)
    {
        Console.WriteLine("{\"ok\":false,\"error\":\"" + JsonEscape(message) + "\"}");
    }

    private static byte[] MakeJpeg(Image source, int maxSize)
    {
        double scale = Math.Min(1.0, (double)maxSize / Math.Max(source.Width, source.Height));
        int width = Math.Max(1, (int)Math.Round(source.Width * scale));
        int height = Math.Max(1, (int)Math.Round(source.Height * scale));
        using (Bitmap canvas = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        using (Graphics graphics = Graphics.FromImage(canvas))
        {
            graphics.Clear(Background);
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.SmoothingMode = SmoothingMode.HighQuality;
            graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            graphics.DrawImage(source, 0, 0, width, height);

            ImageCodecInfo jpeg = null;
            foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders())
            {
                if (codec.MimeType == "image/jpeg") { jpeg = codec; break; }
            }
            using (MemoryStream stream = new MemoryStream())
            using (EncoderParameters parameters = new EncoderParameters(1))
            {
                parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 72L);
                if (jpeg != null) canvas.Save(stream, jpeg, parameters);
                else canvas.Save(stream, ImageFormat.Jpeg);
                return stream.ToArray();
            }
        }
    }

    private static bool TryShellThumbnail(string path, int size, out Image image, out string error)
    {
        image = null;
        error = null;
        IntPtr hBitmap = IntPtr.Zero;
        try
        {
            IShellItemImageFactory factory;
            Guid iid = typeof(IShellItemImageFactory).GUID;
            SHCreateItemFromParsingName(path, IntPtr.Zero, iid, out factory);
            if (factory == null)
            {
                error = "Shell item is unavailable.";
                return false;
            }

            SIZE request = new SIZE { cx = size, cy = size };
            int hr = factory.GetImage(request, SIIGBF.ThumbnailOnly | SIIGBF.BiggerSizeOk, out hBitmap);
            if (hr != 0 || hBitmap == IntPtr.Zero)
            {
                hBitmap = IntPtr.Zero;
                hr = factory.GetImage(request, SIIGBF.ThumbnailOnly, out hBitmap);
            }
            if (hr != 0 || hBitmap == IntPtr.Zero)
            {
                error = "No thumbnail is available for this file (HRESULT 0x" + hr.ToString("X8", CultureInfo.InvariantCulture) + ").";
                return false;
            }

            using (Bitmap source = Image.FromHbitmap(hBitmap))
            {
                image = (Image)source.Clone();
            }
            return true;
        }
        catch (Exception exception)
        {
            error = exception.Message;
            return false;
        }
        finally
        {
            if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap);
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--check")
        {
            Console.WriteLine("{\"ok\":true,\"helper\":\"ThumbnailHelper\"}");
            return 0;
        }

        if (args.Length < 1)
        {
            EmitError("thumb requires a file path.");
            return 2;
        }

        string path = args[0];
        int size = 200;
        if (args.Length > 1) int.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out size);
        if (size < 32) size = 32;
        if (size > 512) size = 512;

        try
        {
            if (!File.Exists(path))
            {
                EmitError("File not found.");
                return 1;
            }

            Image image;
            string error;
            if (!TryShellThumbnail(path, size, out image, out error))
            {
                // Fall back to decoding the image directly with GDI+ for image
                // formats Shell may not expose a thumbnail handler for.
                try
                {
                    using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    using (Image direct = Image.FromStream(stream, true, true))
                    {
                        image = (Image)direct.Clone();
                    }
                    error = null;
                }
                catch
                {
                    EmitError(error ?? "No thumbnail is available.");
                    return 1;
                }
            }

            using (image)
            {
                byte[] bytes = MakeJpeg(image, size);
                Console.WriteLine("{\"ok\":true,\"image\":\"data:image/jpeg;base64," + Convert.ToBase64String(bytes) + "\",\"width\":" + image.Width + ",\"height\":" + image.Height + "}");
                return 0;
            }
        }
        catch (Exception exception)
        {
            EmitError(exception.Message);
            return 1;
        }
    }
}
