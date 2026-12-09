using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace MicEffects
{
    // Checks the GitHub release feed and hands a verified archive to the portable installer.
    internal sealed class Updater
    {
        private const string ArchiveName = "SonaDesk.zip";
        private const string LauncherName = "SonaDesk.exe";
        private const string StagePrefix = ".mic-effects-update-";
        private static readonly Regex StageName = new Regex(@"^\.mic-effects-update-[0-9a-f]{32}$");
        private static readonly Regex ReleaseTag = new Regex(@"^v(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$");
        private static readonly Regex Repository = new Regex(@"^[a-z\d][a-z\d-]{0,38}/[a-z\d_.-]{1,100}$", RegexOptions.IgnoreCase);
        private static readonly string[] DownloadHosts = { "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com" };

        private readonly string root;
        private readonly string executable;
        private readonly string repository;
        private readonly Version version;
        private readonly Action<object> notify;
        private readonly Action quit;
        private readonly Action<Action> dispatch;
        private Release release;
        private CancellationTokenSource operation;

        internal object State { get; private set; } = new Dictionary<string, object> { ["phase"] = "idle" };
        private string Phase => (string)((Dictionary<string, object>)State)["phase"];

        private sealed class Release
        {
            internal string Tag, Version, Digest;
            internal long Size;
        }

        internal Updater(string root, string executable, Action<object> notify, Action quit, Action<Action> dispatch)
        {
            this.executable = executable;
            this.root = string.Equals(Path.GetFileName(executable), LauncherName, StringComparison.OrdinalIgnoreCase) ? root : null;
            this.notify = notify;
            this.quit = quit;
            this.dispatch = dispatch;
            version = typeof(Updater).Assembly.GetName().Version;
            string configured = null;
            try
            {
                using (var stream = typeof(Updater).Assembly.GetManifestResourceStream("update-config.json"))
                using (var reader = new StreamReader(stream))
                    configured = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(reader.ReadToEnd())["repository"] as string;
            }
            catch (Exception) { }
            if (configured != null && Repository.IsMatch(configured) && configured.Split('/')[1] != "." && configured.Split('/')[1] != "..")
                repository = configured;
        }

        private void Publish(Dictionary<string, object> next) => dispatch(() => { State = next; notify(next); });

        private Dictionary<string, object> Available(string phase) => new Dictionary<string, object>
        {
            ["phase"] = phase, ["version"] = release.Version, ["size"] = release.Size
        };

        private static HttpClient Client(bool redirects, TimeSpan timeout)
        {
            var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = redirects }) { Timeout = timeout };
            client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("SonaDesk", typeof(Updater).Assembly.GetName().Version.ToString(3)));
            client.DefaultRequestHeaders.CacheControl = new CacheControlHeaderValue { NoStore = true, NoCache = true };
            return client;
        }

        internal async Task Check()
        {
            if (repository == null || root == null || Phase != "idle") return;
            try
            {
                using (var client = Client(false, TimeSpan.FromSeconds(8)))
                {
                    client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
                    using (var response = await client.GetAsync("https://api.github.com/repos/" + repository + "/releases/latest"))
                    {
                        if (!response.IsSuccessStatusCode) return;
                        var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(await response.Content.ReadAsStringAsync());
                        release = NewerRelease(data);
                    }
                }
                if (release != null) Publish(Available("available"));
            }
            catch (Exception) { /* Network errors can be retried at the next launch. */ }
        }

        private Release NewerRelease(Dictionary<string, object> data)
        {
            if (data == null || data.TryGetValue("draft", out object draft) && draft is bool d && d ||
                data.TryGetValue("prerelease", out object pre) && pre is bool p && p) return null;
            Match tag = ReleaseTag.Match(data.TryGetValue("tag_name", out object name) ? name as string ?? "" : "");
            if (!tag.Success) return null;
            int[] parts = { int.Parse(tag.Groups[1].Value), int.Parse(tag.Groups[2].Value), int.Parse(tag.Groups[3].Value) };
            int[] installed = { version.Major, version.Minor, Math.Max(0, version.Build) };
            int difference = parts.Zip(installed, (a, b) => a - b).FirstOrDefault(value => value != 0);
            if (difference <= 0) return null;
            if (!(data.TryGetValue("assets", out object list) && list is System.Collections.ArrayList assets)) return null;
            var asset = assets.OfType<Dictionary<string, object>>().FirstOrDefault(item =>
                item.TryGetValue("name", out object n) && n as string == ArchiveName &&
                item.TryGetValue("state", out object s) && s as string == "uploaded");
            if (asset == null) return null;
            Match digest = Regex.Match(asset.TryGetValue("digest", out object value) ? value as string ?? "" : "", "^sha256:([0-9a-f]{64})$", RegexOptions.IgnoreCase);
            long size = asset.TryGetValue("size", out object bytes) ? Convert.ToInt64(bytes) : 0;
            if (!digest.Success || size <= 0 || size > 1024L * 1024 * 1024) return null;
            return new Release { Tag = tag.Value, Version = tag.Value.Substring(1), Size = size, Digest = digest.Groups[1].Value.ToLowerInvariant() };
        }

        internal async Task Install()
        {
            if (release == null || operation != null) return;
            operation = new CancellationTokenSource(TimeSpan.FromMinutes(30));
            CancellationToken token = operation.Token;
            string stage = Path.Combine(root, StagePrefix + Guid.NewGuid().ToString("N"));
            bool staged = false, handedOff = false;
            string failure = null;
            try
            {
                var downloading = Available("downloading");
                downloading["progress"] = 0;
                Publish(downloading);
                Directory.CreateDirectory(stage);
                staged = true;
                string archive = Path.Combine(stage, ArchiveName);
                await Download("https://github.com/" + repository + "/releases/download/" + release.Tag + "/" + ArchiveName, archive, token);
                Publish(Available("preparing"));
                string helper = Path.Combine(stage, "SonaDesk.Update.exe");
                File.Copy(executable, helper);
                if (await RunHelper(helper, stage, "--prepare-update " + release.Version + " " + release.Digest) != 0)
                    throw new InvalidDataException();
                token.ThrowIfCancellationRequested();
                Publish(Available("installing"));
                using (var self = Process.GetCurrentProcess())
                using (Process.Start(new ProcessStartInfo(helper, "--install-update " + self.Id)
                {
                    WorkingDirectory = stage, UseShellExecute = false, CreateNoWindow = true
                })) { }
                handedOff = true;
                dispatch(quit);
            }
            catch (UnauthorizedAccessException) { failure = "updateWriteFailed"; }
            catch (InvalidDataException) { failure = "updateInvalid"; }
            catch (Exception) { failure = "updateDownloadFailed"; }
            finally
            {
                if (staged && !handedOff) await Task.Run(() => RemoveStage(stage));
                operation = null;
            }
            if (failure != null && !token.IsCancellationRequested)
            {
                var error = Available("error");
                error["error"] = failure;
                Publish(error);
            }
        }

        private async Task Download(string url, string target, CancellationToken token)
        {
            using (var client = Client(true, System.Threading.Timeout.InfiniteTimeSpan))
            using (var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token))
            {
                Uri final = response.RequestMessage.RequestUri;
                if (!response.IsSuccessStatusCode || final.Scheme != Uri.UriSchemeHttps || !DownloadHosts.Contains(final.Host))
                    throw new IOException("Download failed.");
                using (var input = await response.Content.ReadAsStreamAsync())
                using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (var hash = SHA256.Create())
                {
                    byte[] buffer = new byte[128 * 1024];
                    long bytes = 0;
                    int percent = 0, count;
                    while ((count = await input.ReadAsync(buffer, 0, buffer.Length, token)) > 0)
                    {
                        bytes += count;
                        if (bytes > release.Size) throw new InvalidDataException();
                        hash.TransformBlock(buffer, 0, count, null, 0);
                        await output.WriteAsync(buffer, 0, count, token);
                        int next = (int)(100 * bytes / release.Size);
                        if (next != percent)
                        {
                            percent = next;
                            var progress = Available("downloading");
                            progress["progress"] = percent;
                            Publish(progress);
                        }
                    }
                    hash.TransformFinalBlock(buffer, 0, 0);
                    string digest = BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
                    if (bytes != release.Size || digest != release.Digest) throw new InvalidDataException();
                }
            }
        }

        private static Task<int> RunHelper(string helper, string stage, string arguments) => Task.Run(() =>
        {
            using (var process = Process.Start(new ProcessStartInfo(helper, arguments)
            {
                WorkingDirectory = stage, UseShellExecute = false, CreateNoWindow = true
            }))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        });

        // A relaunch after an update names its stage folder; the result decides what the window reports.
        internal async Task Finish(string[] args)
        {
            string argument = args.FirstOrDefault(value => value.StartsWith("--mic-effects-update=", StringComparison.Ordinal));
            string name = argument?.Substring("--mic-effects-update=".Length);
            if (root == null || name == null || !StageName.IsMatch(name)) return;
            string stage = Path.Combine(root, name);
            try
            {
                if (!Directory.Exists(stage) || (File.GetAttributes(stage) & FileAttributes.ReparsePoint) != 0) return;
                string result = File.ReadAllText(Path.Combine(stage, "result"));
                if (result == "restored") Publish(new Dictionary<string, object> { ["phase"] = "restored" });
                if (result == "installed" || result == "restored") await Task.Run(() => RemoveStage(stage));
            }
            catch (Exception) { /* Keep recovery files if cleanup fails. */ }
        }

        private static void RemoveStage(string stage)
        {
            for (int attempt = 0; attempt < 8; attempt++)
            {
                try { if (Directory.Exists(stage)) Directory.Delete(stage, true); return; }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { Thread.Sleep(250); }
            }
        }

        internal void Stop()
        {
            if (Phase != "installing") operation?.Cancel();
        }
    }
}
