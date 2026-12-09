using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Windows.Forms;

namespace MicEffects
{
    internal static class Program
    {
        // Libraries ship inside the executable. Each is loaded once so that types stay identical.
        private static readonly string[] Libraries =
            { "NAudio.Core", "NAudio.Wasapi", "Microsoft.Web.WebView2.Core", "Microsoft.Web.WebView2.WinForms" };
        private static readonly Dictionary<string, Assembly> Loaded = new Dictionary<string, Assembly>();

        [STAThread]
        private static int Main(string[] args)
        {
            AppDomain.CurrentDomain.AssemblyResolve += LoadLibrary;
            if (args.Length > 0)
            {
                switch (args[0])
                {
                    case "--prepare-update":
                    case "--install-update": return PortableUpdate.Run(args);
                    case "--setup-session": return SetupSession.Run(args);
                    case "--attach":
                    case "--detach": return ApoSetup.Run(args);
                }
            }
            return RunApplication(args);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int RunApplication(string[] args)
        {
            // The name stays from the separate audio host so an older copy that is still running is detected.
            using (var instance = new Mutex(true, @"Local\MicEffects.19646439" + (Shell.Qa ? ".qa" : ""), out bool first))
            {
                if (!first)
                {
                    if (EventWaitHandle.TryOpenExisting(Shell.RevealName, out EventWaitHandle running))
                        using (running) running.Set();
                    else
                        MessageBox.Show(Shell.Message("audioDuplicate"), "SonaDesk", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return 8;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try { NativeRuntime.Prepare(); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
                {
                    MessageBox.Show(Shell.Message("audioLaunchFailed"), "SonaDesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
                using (var shell = new Shell(args))
                    Application.Run(shell.Start());
                return 0;
            }
        }

        private static Assembly LoadLibrary(object sender, ResolveEventArgs args)
        {
            string name = new AssemblyName(args.Name).Name;
            if (Array.IndexOf(Libraries, name) < 0) return null;
            lock (Loaded)
            {
                if (Loaded.TryGetValue(name, out Assembly assembly)) return assembly;
                using (Stream resource = typeof(Program).Assembly.GetManifestResourceStream(name + ".dll"))
                using (var bytes = new MemoryStream())
                {
                    if (resource == null) return null;
                    resource.CopyTo(bytes);
                    assembly = Assembly.Load(bytes.ToArray());
                }
                Loaded[name] = assembly;
                return assembly;
            }
        }
    }
}
