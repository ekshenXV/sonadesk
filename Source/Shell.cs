using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MicEffects
{
    // The application window: a borderless WebView2 page, the tray icon and the services the page asks for.
    internal sealed class Shell : Form
    {
        // SONADESK_QA=1 opens the interface for automated checks: no audio engine, no tray, no updates,
        // a window that never takes focus, and the page reachable for a test driver on port 9339.
        internal static readonly bool Qa = Environment.GetEnvironmentVariable("SONADESK_QA") == "1";
        // SONADESK_DEBUG_PORT lets a test driver reach the page of a normal, fully working copy.
        private static readonly string DebugPort = int.TryParse(Environment.GetEnvironmentVariable("SONADESK_DEBUG_PORT"), out int port) && port > 1024 && port < 65536 ? port.ToString() : null;
        internal static readonly string RevealName = @"Local\SonaDesk.Show" + (Qa ? ".qa" : "");
        private const string Host = "sonadesk.invalid";
        private const string Origin = "https://" + Host;
        private const string Page = Origin + "/index.html";
        private const int QuitMessage = 0x8000 + 0x53;
        private static readonly Size Preferred = new Size(930, 680);
        private const int MinimumHeight = 470;
        private static readonly Dictionary<string, Color> WindowColors = new Dictionary<string, Color>
        {
            ["light"] = ColorTranslator.FromHtml("#edf4fc"), ["dark"] = ColorTranslator.FromHtml("#121b28")
        };
        private static readonly Dictionary<string, string> Assets = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["index.html"] = "text/html; charset=utf-8", ["app.js"] = "text/javascript; charset=utf-8",
            ["locales.js"] = "text/javascript; charset=utf-8", ["style.css"] = "text/css; charset=utf-8",
            ["eq-cursor.svg"] = "image/svg+xml", ["fonts/inter-latin.woff2"] = "font/woff2",
            ["fonts/inter-cyrillic.woff2"] = "font/woff2", ["fonts/mono-latin.woff2"] = "font/woff2",
            ["fonts/mono-cyrillic.woff2"] = "font/woff2"
        };

        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
        private readonly bool autostart;
        private readonly string[] arguments;
        private readonly Updater updater;
        private readonly EventWaitHandle reveal;
        private RegisteredWaitHandle revealWait;
        private WebView2 browser;
        private AudioHost host;
        private NotifyIcon tray;
        private TrayMenu trayMenu;
        // Completes once the audio engine has loaded devices, presets and plug-ins.
        private readonly TaskCompletionSource<bool> initialized = new TaskCompletionSource<bool>();
        private bool quitting;
        private bool pageShown;
        private bool rendererFailed;
        private bool browserFailed;
        private static Appearance appearance = Appearance.Load();

        internal Shell(string[] args)
        {
            arguments = args;
            autostart = Array.IndexOf(args, "--autostart") >= 0;
            Text = "SonaDesk";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (ArgumentException) { }
            FormBorderStyle = FormBorderStyle.Sizable;
            MaximizeBox = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = WindowColors[appearance.Theme];
            reveal = new EventWaitHandle(false, EventResetMode.AutoReset, RevealName);
            updater = new Updater(Path.GetDirectoryName(Application.ExecutablePath), Application.ExecutablePath,
                state => PostEvent("update-state", state), Quit, action => BeginInvoke(action));
        }

        // Creates the window and the audio engine; the window appears once the page has painted.
        internal ApplicationContext Start()
        {
            CreateHandle();
            Place();
            host = new AudioHost(Handle, SendAudio);
            if (Qa)
            {
                host.Suspend();
                initialized.TrySetResult(true);
            }
            else CreateTray();
            revealWait = ThreadPool.RegisterWaitForSingleObject(reveal, (_, __) =>
            {
                try { BeginInvoke((Action)(() => _ = ShowWindow())); } catch (InvalidOperationException) { }
            }, null, -1, false);
            _ = StartBrowser();
            return host;
        }

        // Runs after the window is on screen: loading plug-ins or a Windows prompt must not delay it.
        private async void Initialize()
        {
            try
            {
                await host.Execute(json.Serialize(new { Id = 0, Op = "init", Enabled = autostart }));
                try { Startup.Migrate(AudioHost.LegacyStartupCommand()); }
                catch (Exception error) { Debug.WriteLine("Could not migrate the Windows startup entry: " + error.Message); }
            }
            finally { initialized.TrySetResult(true); }
        }

        internal static string Message(string key) => Strings.Get(appearance.Language, key);

        private float Dpi => DeviceDpi / 96f;

        private void Place()
        {
            Screen screen = Qa ? Array.Find(Screen.AllScreens, item => !item.Primary) ?? Screen.PrimaryScreen : Screen.FromPoint(Cursor.Position);
            Rectangle work = screen.WorkingArea;
            Size frame = Size - ClientSize;
            int width = Math.Min((int)Math.Round(Preferred.Width * Dpi) + frame.Width, work.Width);
            int height = Math.Min((int)Math.Round(Preferred.Height * Dpi) + frame.Height, work.Height);
            ApplyLimits(width);
            Bounds = new Rectangle(work.Left + (work.Width - width) / 2, work.Top + (work.Height - height) / 2, width, height);
        }

        private void ApplyLimits(int width)
        {
            Size frame = Size - ClientSize;
            int minimum = Math.Min((int)Math.Round(MinimumHeight * Dpi) + frame.Height, Screen.FromHandle(Handle).WorkingArea.Height);
            MinimumSize = new Size(width, minimum);
            MaximumSize = new Size(width, short.MaxValue); // Only the height can change.
        }

        private async Task StartBrowser()
        {
            try
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(NativeRuntime.Directory);
                try { CoreWebView2Environment.GetAvailableBrowserVersionString(); }
                catch (WebView2RuntimeNotFoundException)
                {
                    if (MessageBox.Show(Message("webViewMissing"), "SonaDesk", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                        Process.Start(new ProcessStartInfo("https://developer.microsoft.com/microsoft-edge/webview2/") { UseShellExecute = true })?.Dispose();
                    Quit();
                    return;
                }
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MicEffects", Qa ? "WebView2-QA" : "WebView2");
                var options = new CoreWebView2EnvironmentOptions("--disable-features=msSmartScreenProtection" + (Qa ? " --remote-debugging-port=9339" : DebugPort != null ? " --remote-debugging-port=" + DebugPort : ""))
                    { AreBrowserExtensionsEnabled = false };
                var environment = await CoreWebView2Environment.CreateAsync(null, data, options);
                browser = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = WindowColors[appearance.Theme] };
                Controls.Add(browser);
                await browser.EnsureCoreWebView2Async(environment);
                var core = browser.CoreWebView2;
                var settings = core.Settings;
                settings.AreDefaultContextMenusEnabled = false;
                settings.AreDevToolsEnabled = false;
                settings.AreHostObjectsAllowed = false;
                settings.IsStatusBarEnabled = false;
                settings.IsZoomControlEnabled = false;
                settings.IsPinchZoomEnabled = false;
                settings.AreBrowserAcceleratorKeysEnabled = false;
                settings.IsPasswordAutosaveEnabled = false;
                settings.IsGeneralAutofillEnabled = false;
                settings.IsSwipeNavigationEnabled = false;
                core.AddWebResourceRequestedFilter(Origin + "/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += ServeAsset;
                core.NavigationStarting += (_, e) => { if (e.Uri != Page) e.Cancel = true; };
                core.NewWindowRequested += (_, e) => e.Handled = true;
                core.DownloadStarting += (_, e) => e.Cancel = true;
                core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
                core.WebMessageReceived += Receive;
                core.ProcessFailed += (_, e) =>
                {
                    if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) browserFailed = true;
                    else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited ||
                             e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive) rendererFailed = true;
                    else return;
                    if (!quitting) HideWindow();
                };
                core.Navigate(Page);
            }
            catch (Exception error)
            {
                Debug.WriteLine(error);
                if (quitting) return;
                if (Qa) File.WriteAllText(Path.Combine(Path.GetTempPath(), "sonadesk-qa-error.txt"), error.ToString());
                MessageBox.Show(Message("webViewFailed"), "SonaDesk", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Quit();
            }
        }

        private void ServeAsset(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            var uri = new Uri(e.Request.Uri);
            string name = uri.AbsolutePath.TrimStart('/');
            var environment = browser.CoreWebView2.Environment;
            if (uri.Host != Host || !Assets.TryGetValue(name, out string type))
            {
                e.Response = environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                return;
            }
            Stream content = typeof(Shell).Assembly.GetManifestResourceStream("ui/" + name);
            if (name == "index.html")
            {
                string html;
                using (var reader = new StreamReader(content, Encoding.UTF8)) html = reader.ReadToEnd();
                html = html.Replace("<html lang=\"ru\">",
                    "<html lang=\"" + appearance.Language + "\" data-theme=\"" + appearance.Theme + "\"" + (autostart ? " data-autostart" : "") + ">");
                content = new MemoryStream(new UTF8Encoding(false).GetBytes(html));
            }
            e.Response = environment.CreateWebResourceResponse(content, 200, "OK",
                "Content-Type: " + type + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff");
        }

        private void SendAudio(string message)
        {
            // A hidden window is suspended; it gets a fresh state when it reappears.
            if (!Visible) return;
            Post("{\"audio\":" + message + "}");
        }

        private void Post(string message)
        {
            if (IsDisposed || browser?.CoreWebView2 == null) return;
            try { browser.CoreWebView2.PostWebMessageAsJson(message); }
            catch (InvalidOperationException) { }
            catch (COMException) { }
        }

        private void PostEvent(string name, object state = null) =>
            Post(json.Serialize(new Dictionary<string, object> { ["event"] = name, ["state"] = state }));

        private async void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            int id = 0;
            try
            {
                if (e.Source != Page) return;
                string message = e.WebMessageAsJson;
                if (message.Length > 64 * 1024) return;
                var request = json.Deserialize<Dictionary<string, object>>(message);
                string op = request.TryGetValue("op", out object name) ? name as string : null;
                if (request.TryGetValue("id", out object number)) id = Convert.ToInt32(number);
                object[] args = request.TryGetValue("args", out object list) && list is System.Collections.ArrayList items ? items.ToArray() : Array.Empty<object>();
                object Arg(int index) => index < args.Length ? args[index] : null;
                if (quitting) { Reply(id, error: "offline"); return; }
                switch (op)
                {
                    case "audio":
                        if (!(Arg(0) is string line)) throw new ArgumentException();
                        _ = host.Execute(line);
                        return;
                    case "ready":
                        if (!pageShown) { pageShown = true; await ShowWindow(); }
                        return;
                    case "get-state":
                        await initialized.Task;
                        ReplyRaw(id, host.State());
                        return;
                    case "get-update-state": Reply(id, updater.State); return;
                    case "install-update": _ = updater.Install(); Reply(id); return;
                    case "set-appearance": Reply(id, SetAppearance(Arg(0) as string, Arg(1) as string)); return;
                    case "get-startup":
                        await initialized.Task;
                        Reply(id, new { enabled = Startup.Enabled() });
                        return;
                    case "set-startup":
                        if (!(Arg(0) is bool enable)) throw new InvalidOperationException("invalidStartup");
                        await initialized.Task;
                        try { Startup.Set(enable); } catch (Exception error) { Debug.WriteLine(error.Message); }
                        bool actual = Startup.Enabled();
                        Reply(id, actual == enable ? (object)new { enabled = actual } : new { enabled = actual, error = "startupFailed" });
                        return;
                    case "pick-effect": Reply(id, PickEffect(Arg(0) is bool bundle && bundle)); return;
                    case "minimize": WindowState = FormWindowState.Minimized; Reply(id); return;
                    case "close": Reply(id); HideWindow(); return;
                    case "drag":
                        if ((GetAsyncKeyState(SystemInformation.MouseButtonsSwapped ? 0x02 : 0x01) & 0x8000) == 0) return;
                        ReleaseCapture();
                        SendMessage(Handle, 0x00A1, new IntPtr(2), IntPtr.Zero); // WM_NCLBUTTONDOWN on the caption
                        return;
                }
            }
            catch (Exception error)
            {
                Reply(id, error: error is InvalidOperationException ? error.Message : "offline");
            }
        }

        private void Reply(int id, object value = null, string error = null)
        {
            if (id == 0) return;
            var message = new Dictionary<string, object> { ["id"] = id };
            if (error != null) message["error"] = error;
            else message["value"] = value;
            Post(json.Serialize(message));
        }

        private void ReplyRaw(int id, string value) => Post("{\"id\":" + id + ",\"value\":" + value + "}");

        private object SetAppearance(string key, string value)
        {
            bool theme = key == "theme" && (value == "light" || value == "dark");
            bool language = key == "language" && (value == "ru" || value == "en");
            if (!theme && !language) throw new InvalidOperationException("invalidAppearance");
            var next = theme ? new Appearance(value, appearance.Language) : new Appearance(appearance.Theme, value);
            if (next.Theme != appearance.Theme || next.Language != appearance.Language)
            {
                try { if (!Qa) next.Save(); }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
                {
                    throw new InvalidOperationException("appearanceFailed");
                }
                appearance = next;
                if (theme)
                {
                    BackColor = WindowColors[next.Theme];
                    if (browser != null) browser.DefaultBackgroundColor = BackColor;
                    if (trayMenu != null) trayMenu.Theme = next.Theme;
                }
                else if (trayMenu != null) trayMenu.Language = next.Language;
            }
            return new { theme = appearance.Theme, language = appearance.Language };
        }

        private string PickEffect(bool bundle)
        {
            string start = Path.Combine(Environment.GetEnvironmentVariable("CommonProgramFiles") ?? @"C:\Program Files\Common Files", "VST3");
            string plugin;
            if (bundle)
            {
                using (var dialog = new FolderBrowserDialog { Description = Message("selectFolder"), SelectedPath = start, ShowNewFolderButton = false })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return null;
                    plugin = dialog.SelectedPath;
                }
                if (!Directory.Exists(plugin) || !string.Equals(Path.GetExtension(plugin), ".vst3", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("invalidFolder");
            }
            else
            {
                using (var dialog = new OpenFileDialog
                {
                    Title = Message("selectEffect"), InitialDirectory = Directory.Exists(start) ? start : null,
                    Filter = Message("vstFilter") + " (*.dll; *.vst3)|*.dll;*.vst3", CheckFileExists = true, DereferenceLinks = true
                })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return null;
                    plugin = dialog.FileName;
                }
            }
            // A binary picked inside a bundle (Name.vst3\Contents\x86_64-win\Name.vst3) stands for the bundle.
            string parent = Path.GetDirectoryName(plugin);
            if (string.Equals(Path.GetExtension(plugin), ".vst3", StringComparison.OrdinalIgnoreCase) && parent != null &&
                string.Equals(Path.GetFileName(parent), "x86_64-win", StringComparison.OrdinalIgnoreCase) &&
                string.Equals(Path.GetFileName(Path.GetDirectoryName(parent)), "Contents", StringComparison.OrdinalIgnoreCase))
            {
                string root = Path.GetFullPath(Path.Combine(plugin, "..", "..", ".."));
                if (string.Equals(Path.GetFileName(root), Path.GetFileName(plugin), StringComparison.OrdinalIgnoreCase)) plugin = root;
            }
            return plugin;
        }

        private async Task ShowWindow()
        {
            if (quitting || IsDisposed) return;
            if (browserFailed)
            {
                browserFailed = rendererFailed = false;
                Controls.Remove(browser);
                browser.Dispose();
                browser = null;
                pageShown = false;
                await StartBrowser();
                return;
            }
            if (rendererFailed)
            {
                rendererFailed = false;
                pageShown = false;
                browser.CoreWebView2.Reload();
                return;
            }
            if (browser?.CoreWebView2 == null || !pageShown) return;
            bool wasHidden = !Visible;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            browser.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal;
            Show();
            if (Qa) SetWindowPos(Handle, new IntPtr(1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // behind other windows
            else Activate();
            if (wasHidden) Post("{\"audio\":{\"state\":" + host.State() + "}}");
            if (!audioStarted && !Qa)
            {
                audioStarted = true;
                BeginInvoke((Action)Initialize);
            }
            if (!updaterStarted && !Qa)
            {
                updaterStarted = true;
                await updater.Finish(arguments);
                _ = updater.Check();
            }
        }

        private bool updaterStarted;
        private bool audioStarted;

        private async void HideWindow()
        {
            PostEvent("window-hidden");
            Hide();
            _ = host.Execute("{\"Id\":0,\"Op\":\"hide\"}");
            // In the tray the page sleeps: no rendering, no timers and a smaller memory footprint.
            var core = browser?.CoreWebView2;
            if (core == null || rendererFailed || browserFailed) return;
            try
            {
                core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Low;
                await Task.Delay(400); // let dialogs and popovers finish closing
                if (!Visible && !quitting) await core.TrySuspendAsync();
            }
            catch (Exception error) when (error is InvalidOperationException || error is COMException) { }
        }

        private void Quit()
        {
            if (quitting) return;
            quitting = true;
            updater.Stop();
            Hide();
            if (tray != null) tray.Visible = false;
            var deadline = new System.Windows.Forms.Timer { Interval = 4000 };
            deadline.Tick += (_, __) => { deadline.Dispose(); Environment.Exit(0); };
            deadline.Start();
            if (Qa) { host.ExitThread(); return; }
            _ = host.Execute("{\"Id\":0,\"Op\":\"quit\"}");
        }

        private void CreateTray()
        {
            trayMenu = new TrayMenu(appearance.Theme, appearance.Language, () => _ = ShowWindow(), Quit);
            Icon icon;
            using (var stream = typeof(Shell).Assembly.GetManifestResourceStream("tray.ico"))
                icon = new Icon(stream, SystemInformation.SmallIconSize);
            tray = new NotifyIcon { Text = "SonaDesk", Icon = icon, ContextMenuStrip = trayMenu.Menu, Visible = true };
            tray.DoubleClick += (_, __) => _ = ShowWindow();
        }

        protected override bool ShowWithoutActivation => Qa;

        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                if (Qa) parameters.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                return parameters;
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!quitting && (e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing))
            {
                Quit();
                return;
            }
            if (quitting) return;
            // The close button, Alt+F4 and the taskbar keep SonaDesk running in the tray.
            e.Cancel = true;
            HideWindow();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020); // SWP_FRAMECHANGED
        }

        protected override void WndProc(ref Message m)
        {
            switch (m.Msg)
            {
                case QuitMessage:
                    Quit();
                    return;
                case 0x0083 when m.WParam != IntPtr.Zero: // WM_NCCALCSIZE: the page draws the title bar.
                    int top = Marshal.ReadInt32(m.LParam, 4);
                    base.WndProc(ref m);
                    Marshal.WriteInt32(m.LParam, 4, top);
                    m.Result = IntPtr.Zero;
                    return;
                case 0x02E0: // WM_DPICHANGED
                    base.WndProc(ref m);
                    var suggested = (RECT)Marshal.PtrToStructure(m.LParam, typeof(RECT));
                    MinimumSize = MaximumSize = Size.Empty;
                    Bounds = Rectangle.FromLTRB(suggested.Left, suggested.Top, suggested.Right, suggested.Bottom);
                    ApplyLimits(Width);
                    return;
                case 0x0011: // WM_QUERYENDSESSION
                case 0x0016: // WM_ENDSESSION
                    if (m.Msg == 0x0016 && m.WParam != IntPtr.Zero) Quit();
                    break;
            }
            base.WndProc(ref m);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                revealWait?.Unregister(null);
                reveal.Dispose();
                if (tray != null) { tray.Visible = false; tray.Icon?.Dispose(); tray.Dispose(); }
                trayMenu?.Dispose();
                browser?.Dispose();
            }
            base.Dispose(disposing);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);

        private sealed class Appearance
        {
            private static readonly string File = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Mic Effects", "appearance.json");
            internal readonly string Theme, Language;

            internal Appearance(string theme, string language) { Theme = theme; Language = language; }

            internal static Appearance Load()
            {
                try
                {
                    var saved = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(System.IO.File.ReadAllText(File));
                    saved.TryGetValue("theme", out object theme);
                    saved.TryGetValue("language", out object language);
                    return new Appearance(theme as string == "dark" ? "dark" : "light", language as string == "en" ? "en" : "ru");
                }
                catch (Exception) { return new Appearance("light", "ru"); }
            }

            internal void Save()
            {
                Directory.CreateDirectory(Path.GetDirectoryName(File));
                string temporary = File + ".tmp";
                System.IO.File.WriteAllText(temporary, new JavaScriptSerializer().Serialize(new { theme = Theme, language = Language }), new UTF8Encoding(false));
                if (System.IO.File.Exists(File)) System.IO.File.Replace(temporary, File, null);
                else System.IO.File.Move(temporary, File);
            }
        }
    }
}
