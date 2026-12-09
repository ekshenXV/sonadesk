using System;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Win32;

namespace MicEffects
{
    // The per-user Windows startup entry, in the same format the earlier Electron shell wrote.
    internal static class Startup
    {
        private const string Name = "SonaDesk";
        private const string LegacyName = "Mic Effects";
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string ApprovedKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
        private static readonly Regex Command = new Regex(@"^(?:""([^""]+)""|([^""]+?))\s+--autostart\s*$", RegexOptions.IgnoreCase);

        private static string Executable => Application.ExecutablePath;

        internal static bool Enabled() => Matches(Read(Name), Executable) && Approved(Name);

        internal static void Set(bool enabled)
        {
            using (var run = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (enabled) run.SetValue(Name, "\"" + Executable + "\" --autostart", RegistryValueKind.String);
                else run.DeleteValue(Name, false);
            }
            using (var approved = Registry.CurrentUser.CreateSubKey(ApprovedKey))
            {
                // Task Manager keeps its own switch here; turning startup on in the app clears a disabled mark.
                if (enabled) approved.SetValue(Name, new byte[] { 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }, RegistryValueKind.Binary);
                else approved.DeleteValue(Name, false);
            }
        }

        // Mic Effects registered itself under another name and executable.
        internal static void Migrate(string legacy)
        {
            string previous = PathOf(legacy);
            if (previous == null || !Path.IsPathRooted(previous) ||
                !string.Equals(Path.GetFileName(previous), "miceffects.exe", StringComparison.OrdinalIgnoreCase)) return;
            if (Approved(LegacyName) && !Enabled())
            {
                Set(true);
                if (!Enabled()) return;
            }
            using (var run = Registry.CurrentUser.CreateSubKey(RunKey)) run.DeleteValue(LegacyName, false);
            using (var approved = Registry.CurrentUser.CreateSubKey(ApprovedKey)) approved.DeleteValue(LegacyName, false);
        }

        private static string Read(string name)
        {
            using (var run = Registry.CurrentUser.OpenSubKey(RunKey))
                return run?.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
        }

        private static string PathOf(string command)
        {
            Match match = Command.Match(command ?? "");
            if (!match.Success) return null;
            return match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value;
        }

        private static bool Matches(string command, string executable)
        {
            string path = PathOf(command);
            if (path == null) return false;
            try { return string.Equals(Path.GetFullPath(path), Path.GetFullPath(executable), StringComparison.OrdinalIgnoreCase); }
            catch (Exception error) when (error is ArgumentException || error is NotSupportedException || error is PathTooLongException) { return false; }
        }

        private static bool Approved(string name)
        {
            using (var approved = Registry.CurrentUser.OpenSubKey(ApprovedKey))
                return !(approved?.GetValue(name) is byte[] state) || state.Length == 0 || (state[0] & 1) == 0;
        }
    }
}
