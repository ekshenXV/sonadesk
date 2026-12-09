using System;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace MicEffects
{
    // Native helpers ship inside the executable and are written once per build to the local profile.
    internal static class NativeRuntime
    {
        private static readonly string[] Files = { "WebView2Loader.dll", "MicEffects.Vst3.dll" };

        internal static string Directory { get; private set; }

        internal static void Prepare()
        {
            var assembly = typeof(NativeRuntime).Assembly;
            var payloads = Files.Select(name =>
            {
                using (var resource = assembly.GetManifestResourceStream(name))
                using (var bytes = new MemoryStream())
                {
                    resource.CopyTo(bytes);
                    return (Name: name, Bytes: bytes.ToArray());
                }
            }).ToArray();

            string version;
            using (var sha = SHA256.Create())
            {
                foreach (var payload in payloads) sha.TransformBlock(payload.Bytes, 0, payload.Bytes.Length, null, 0);
                sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                version = BitConverter.ToString(sha.Hash, 0, 12).Replace("-", "");
            }
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MicEffects", "Runtime");
            Directory = Path.Combine(root, version);
            System.IO.Directory.CreateDirectory(Directory);
            foreach (var payload in payloads) Write(Path.Combine(Directory, payload.Name), payload.Bytes);
            RemoveOldBuilds(root, version);

            // Later lookups of the VST3 host by name resolve to this already loaded copy.
            if (LoadLibraryEx(Path.Combine(Directory, "MicEffects.Vst3.dll"), IntPtr.Zero, 0) == IntPtr.Zero)
                throw new IOException("VST3 host", new Win32Exception());
        }

        private static void Write(string path, byte[] bytes)
        {
            if (File.Exists(path))
            {
                byte[] existing = File.ReadAllBytes(path);
                if (existing.Length == bytes.Length && existing.SequenceEqual(bytes)) return;
            }
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllBytes(temporary, bytes);
                if (File.Exists(path)) File.Replace(temporary, path, null);
                else File.Move(temporary, path);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }

        private static void RemoveOldBuilds(string root, string current)
        {
            foreach (string folder in System.IO.Directory.GetDirectories(root))
            {
                if (string.Equals(Path.GetFileName(folder), current, StringComparison.OrdinalIgnoreCase)) continue;
                try { System.IO.Directory.Delete(folder, true); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { }
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
    }
}
