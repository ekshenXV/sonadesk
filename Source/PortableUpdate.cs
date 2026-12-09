using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace MicEffects
{
    internal static class PortableUpdate
    {
        private const string Launcher = "SonaDesk.exe";
        // Folders the portable package owns next to SonaDesk.exe. "app" held the earlier Electron runtime.
        private static readonly string[] Folders = { "voice-isolation", "licenses" };
        private const string LegacyRuntime = "app";
        private const string Prepared = "prepared";
        private const string Previous = "previous";
        private const string Archive = "SonaDesk.zip";
        private const string ZipRoot = "SonaDesk/";
        private const long ExpandedLimit = 3L * 1024 * 1024 * 1024;
        private static readonly char[] InvalidNameCharacters = Path.GetInvalidFileNameChars();
        private static readonly Regex ReservedName = new Regex(@"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", RegexOptions.IgnoreCase);

        internal static int Run(string[] args)
        {
            try
            {
                string stage = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd(Path.DirectorySeparatorChar);
                if (!Regex.IsMatch(Path.GetFileName(stage), @"^\.mic-effects-update-[0-9a-f]{32}$") || IsLink(stage)) return 2;
                if (args[0] == "--prepare-update" && args.Length == 3)
                {
                    Prepare(stage, args[1], args[2]);
                    return 0;
                }
                if (args[0] == "--install-update" && args.Length == 2 && int.TryParse(args[1], out int pid) && pid > 0)
                    return Install(stage, pid);
                return 2;
            }
            catch (Exception) { return 1; }
        }

        private static void Prepare(string stage, string version, string digest)
        {
            string target = Path.Combine(stage, Prepared);
            if (Directory.Exists(target)) throw new IOException("Update was already unpacked.");
            using (var file = File.OpenRead(Path.Combine(stage, Archive)))
            using (var hash = SHA256.Create())
            {
                if (!string.Equals(BitConverter.ToString(hash.ComputeHash(file)).Replace("-", ""), digest, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Update checksum mismatch.");
                file.Position = 0;
                using (var zip = new ZipArchive(file, ZipArchiveMode.Read)) Unpack(zip, target);
            }
            ValidateLayout(target);
            var info = FileVersionInfo.GetVersionInfo(Path.Combine(target, Launcher));
            if (info.FileMajorPart + "." + info.FileMinorPart + "." + info.FileBuildPart != version)
                throw new InvalidDataException("The release version and program version differ.");
        }

        private static void Unpack(ZipArchive zip, string target)
        {
            if (zip.Entries.Count > 2048) throw new InvalidDataException("Too many files in the update.");
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            byte[] buffer = new byte[128 * 1024];
            long total = 0;
            foreach (var entry in zip.Entries)
            {
                string name = entry.FullName.Replace('\\', '/');
                if (name.EndsWith("/", StringComparison.Ordinal)) continue;
                if (!name.StartsWith(ZipRoot, StringComparison.Ordinal)) throw new InvalidDataException("Unexpected ZIP layout.");
                string relative = name.Substring(ZipRoot.Length);
                if (relative != Launcher && !Folders.Any(folder => relative.StartsWith(folder + "/", StringComparison.Ordinal)))
                    throw new InvalidDataException("Unexpected file in the program directory.");
                foreach (string segment in relative.Split('/'))
                    if (segment.Length == 0 || segment.IndexOfAny(InvalidNameCharacters) >= 0 || segment.EndsWith(".") ||
                        segment.EndsWith(" ") || ReservedName.IsMatch(segment)) throw new InvalidDataException("Unsafe ZIP path.");
                if (!seen.Add(relative)) throw new InvalidDataException("Duplicate ZIP path.");
                if (entry.Length < 0 || entry.Length > ExpandedLimit - total) throw new InvalidDataException("Update is too large.");
                total += entry.Length;
                string file = Path.Combine(target, relative.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                using (var input = entry.Open())
                using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    long written = 0;
                    int count;
                    while ((count = input.Read(buffer, 0, buffer.Length)) != 0)
                    {
                        written += count;
                        if (written > entry.Length) throw new InvalidDataException("ZIP entry exceeds its declared size.");
                        output.Write(buffer, 0, count);
                    }
                    if (written != entry.Length) throw new InvalidDataException("Incomplete ZIP entry.");
                }
            }
        }

        private static bool IsLink(string path) => (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;

        private static void ValidateLayout(string root, bool installed = false)
        {
            string launcher = Path.Combine(root, Launcher);
            if (!File.Exists(launcher) || IsLink(launcher)) throw new InvalidDataException("Incomplete SonaDesk installation.");
            if (installed) return;
            foreach (string folder in Folders)
            {
                string path = Path.Combine(root, folder);
                if (!Directory.Exists(path) || IsLink(path)) throw new InvalidDataException("Incomplete SonaDesk installation.");
            }
        }

        private static int Install(string stage, int pid)
        {
            string root = Path.GetDirectoryName(stage);
            string prepared = Path.Combine(stage, Prepared);
            string previous = Path.Combine(stage, Previous);
            string activeLauncher = Path.Combine(root, Launcher);
            string oldLauncher = Path.Combine(previous, Launcher);
            // Each step records how to undo itself; a failure rolls back in reverse order.
            var undo = new Stack<Action>();

            try
            {
                using (var process = Process.GetProcessById(pid))
                    if (!process.WaitForExit(20000)) return 1;
            }
            catch (ArgumentException) { /* The application has already exited. */ }

            try
            {
                ValidateLayout(root, installed: true);
                ValidateLayout(prepared);
                Directory.CreateDirectory(previous);
                foreach (string folder in Folders.Concat(new[] { LegacyRuntime }))
                {
                    string active = Path.Combine(root, folder), kept = Path.Combine(previous, folder);
                    if (!Directory.Exists(active)) continue;
                    if (IsLink(active)) throw new InvalidDataException("Redirected program folder.");
                    Retry(() => Directory.Move(active, kept));
                    undo.Push(() => Retry(() => Directory.Move(kept, active)));
                }
                foreach (string folder in Folders)
                {
                    string active = Path.Combine(root, folder), incoming = Path.Combine(prepared, folder);
                    Retry(() => Directory.Move(incoming, active));
                    undo.Push(() => Retry(() => Directory.Move(active, incoming)));
                }
                Retry(() => File.Replace(Path.Combine(prepared, Launcher), activeLauncher, oldLauncher));
                undo.Push(() => Retry(() => File.Replace(oldLauncher, activeLauncher, null)));
                Relaunch(root, stage, "installed");
                return 0;
            }
            catch (Exception)
            {
                try
                {
                    while (undo.Count > 0) undo.Pop()();
                    Relaunch(root, stage, "restored");
                }
                catch (Exception)
                {
                    MessageBox.Show(Strings.Get(System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ru" ? "ru" : "en",
                        "updateFailed") + stage, "SonaDesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return 1;
            }
        }

        private static void Relaunch(string root, string stage, string outcome)
        {
            File.WriteAllText(Path.Combine(stage, "result"), outcome);
            using (var process = Process.Start(new ProcessStartInfo(Path.Combine(root, Launcher), "--mic-effects-update=" + Path.GetFileName(stage))
            {
                WorkingDirectory = root, UseShellExecute = false
            }))
                if (process == null) throw new IOException("Could not restart SonaDesk.");
        }

        private static void Retry(Action action)
        {
            for (int attempt = 0; ; attempt++)
            {
                try { action(); return; }
                catch (Exception error) when (attempt < 39 && (error is IOException || error is UnauthorizedAccessException))
                { Thread.Sleep(100); }
            }
        }
    }
}
