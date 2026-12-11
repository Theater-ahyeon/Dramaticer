using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace DramaticerLauncher
{
    internal static class NativeJob
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            IntPtr hJob,
            int infoType,
            IntPtr lpJobObjectInfo,
            uint cbJobObjectInfoLength
        );

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        public static IntPtr CreateKillOnCloseJob()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return IntPtr.Zero;

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)length))
                {
                    CloseHandle(job);
                    return IntPtr.Zero;
                }
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
            return job;
        }

        public static void Attach(IntPtr job, Process process)
        {
            if (job == IntPtr.Zero || process == null) return;
            AssignProcessToJobObject(job, process.Handle);
        }
    }

    internal static class Program
    {
        private static readonly Regex StartedUrlRegex =
            new Regex(@"http://127\.0\.0\.1:\d+", RegexOptions.Compiled);

        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool openBrowser = true;
            string dataDirOverride = null;
            string portArg = "0";
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--no-browser")
                {
                    openBrowser = false;
                }
                else if (args[i] == "--data-dir" && i + 1 < args.Length)
                {
                    dataDirOverride = args[++i];
                }
                else if (args[i] == "--port" && i + 1 < args.Length)
                {
                    portArg = args[++i];
                }
            }

            string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string runtimeDir = Path.Combine(appDir, "runtime");
            string nodeExe = Path.Combine(runtimeDir, "node.exe");
            string cliJs = Path.Combine(runtimeDir, "packages", "server", "dist", "cli.js");
            string webDir = Path.Combine(runtimeDir, "packages", "web", "dist");
            string docsDir = Path.Combine(runtimeDir, "docs");
            string dataDir = !string.IsNullOrEmpty(dataDirOverride)
                ? Path.GetFullPath(dataDirOverride)
                : (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("DRAMATICER_DATA_DIR"))
                    ? Path.GetFullPath(Environment.GetEnvironmentVariable("DRAMATICER_DATA_DIR"))
                    : Path.Combine(appDir, "data"));

            if (!File.Exists(nodeExe) || !File.Exists(cliJs))
            {
                if (openBrowser)
                {
                    MessageBox.Show(
                        "未找到内置运行时文件，请确认压缩包已完整解压。\n缺少：" + nodeExe,
                        "Dramaticer 启动失败",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                return 1;
            }

            Directory.CreateDirectory(dataDir);
            string dbPath = Path.Combine(dataDir, "dramaticer.db");
            string envPath = Path.Combine(dataDir, ".env");
            string channelsPath = Path.Combine(dataDir, "channels.yaml");
            string imagesPath = Path.Combine(dataDir, "images.yaml");
            string mediaDir = Path.Combine(dataDir, "images");
            string runtimeUrlFile = Path.Combine(dataDir, "runtime-url.txt");

            IntPtr job = NativeJob.CreateKillOnCloseJob();
            var detectedUrl = new ManualResetEventSlim(false);
            string serverUrl = null;
            var stderrLines = new StringBuilder();

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = string.Format(
                    "\"{0}\" --host 127.0.0.1 --port {1} --db \"{2}\" --env \"{3}\" --channels \"{4}\" --images \"{5}\" --media-dir \"{6}\" --docs-root \"{7}\" --web \"{8}\"",
                    cliJs,
                    portArg,
                    dbPath,
                    envPath,
                    channelsPath,
                    imagesPath,
                    mediaDir,
                    docsDir,
                    webDir
                ),
                WorkingDirectory = runtimeDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("NODE_USE_ENV_PROXY")))
            {
                psi.EnvironmentVariables["NODE_USE_ENV_PROXY"] = "1";
            }

            var child = new Process { StartInfo = psi, EnableRaisingEvents = true };
            child.OutputDataReceived += (s, e) =>
            {
                if (string.IsNullOrEmpty(e.Data)) return;
                Match match = StartedUrlRegex.Match(e.Data);
                if (match.Success && serverUrl == null)
                {
                    serverUrl = match.Value;
                    detectedUrl.Set();
                }
            };
            child.ErrorDataReceived += (s, e) =>
            {
                if (!string.IsNullOrEmpty(e.Data) && stderrLines.Length < 4000)
                {
                    stderrLines.AppendLine(e.Data);
                }
            };

            try
            {
                child.Start();
                NativeJob.Attach(job, child);
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                if (openBrowser)
                {
                    MessageBox.Show(
                        "启动后端服务失败：" + ex.Message,
                        "Dramaticer 启动失败",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                if (job != IntPtr.Zero) NativeJob.CloseHandle(job);
                return 1;
            }

            bool ready = WaitForServerReady(child, detectedUrl, () => serverUrl, 25000);
            if (!ready || serverUrl == null)
            {
                string detail = stderrLines.Length > 0 ? "\n\n错误日志：\n" + stderrLines.ToString() : "";
                SafeStop(child, job);
                if (openBrowser)
                {
                    MessageBox.Show(
                        "Dramaticer 服务未能在 25 秒内就绪。" + detail,
                        "Dramaticer 启动超时",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                return 1;
            }

            try
            {
                File.WriteAllText(runtimeUrlFile, serverUrl + Environment.NewLine, Encoding.UTF8);
            }
            catch { }

            if (openBrowser)
            {
                OpenUrl(serverUrl);
            }

            using (var icon = CreateAppIcon())
            using (var tray = new NotifyIcon())
            {
                tray.Icon = icon;
                tray.Text = "Dramaticer (" + serverUrl + ")";
                tray.Visible = true;

                var menu = new ContextMenuStrip();
                menu.Items.Add("打开 Dramaticer", null, (s, e) => OpenUrl(serverUrl));
                menu.Items.Add("打开数据目录", null, (s, e) => OpenFolder(dataDir));
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add("退出 Dramaticer", null, (s, e) =>
                {
                    tray.Visible = false;
                    Application.ExitThread();
                });
                tray.ContextMenuStrip = menu;
                tray.DoubleClick += (s, e) => OpenUrl(serverUrl);

                child.Exited += (s, e) =>
                {
                    tray.Visible = false;
                    Application.ExitThread();
                };

                Application.Run();
            }

            SafeStop(child, job);
            return 0;
        }

        private static bool WaitForServerReady(
            Process child,
            ManualResetEventSlim detectedUrl,
            Func<string> getUrl,
            int timeoutMs
        )
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (child.HasExited) return false;
                if (detectedUrl.Wait(150))
                {
                    string url = getUrl();
                    if (!string.IsNullOrEmpty(url) && ProbeHealth(url + "/api/health"))
                    {
                        return true;
                    }
                    Thread.Sleep(100);
                }
            }
            return false;
        }

        private static bool ProbeHealth(string healthUrl)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(healthUrl);
                req.Method = "GET";
                req.Timeout = 1500;
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void OpenUrl(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
            }
            catch { }
        }

        private static void OpenFolder(string dir)
        {
            try
            {
                Process.Start(new ProcessStartInfo { FileName = "explorer.exe", Arguments = "\"" + dir + "\"", UseShellExecute = true });
            }
            catch { }
        }

        private static void SafeStop(Process child, IntPtr job)
        {
            try
            {
                if (child != null && !child.HasExited)
                {
                    child.Kill();
                    child.WaitForExit(3000);
                }
            }
            catch { }
            if (job != IntPtr.Zero)
            {
                NativeJob.CloseHandle(job);
            }
        }

        private static Icon CreateAppIcon()
        {
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            using (var bg = new SolidBrush(Color.FromArgb(20, 19, 18)))
            using (var gold = new SolidBrush(Color.FromArgb(229, 193, 123)))
            using (var pen = new Pen(Color.FromArgb(200, 157, 84), 2f))
            using (var font = new Font("Segoe UI", 17f, FontStyle.Bold, GraphicsUnit.Pixel))
            {
                g.Clear(Color.Transparent);
                g.FillRectangle(bg, 2, 2, 28, 28);
                g.DrawRectangle(pen, 3, 3, 26, 26);
                g.DrawString("D", font, gold, 8, 5);
                IntPtr hIcon = bmp.GetHicon();
                return Icon.FromHandle(hIcon);
            }
        }
    }
}
