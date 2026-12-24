// WorkBuddy Codex 客户端启动器
// 把内嵌的 WorkBuddy 本地桥 + 控制台 + Node 运行时解压到本地，然后以隐藏窗口方式启动托盘/控制台。
// 仅依赖 .NET Framework 4.x（Windows 10/11 自带），无需预装 Node 或 WorkBuddy 插件。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("WorkBuddy Codex")]
[assembly: AssemblyProduct("WorkBuddy Codex")]
[assembly: AssemblyDescription("WorkBuddy Codex 1.0.1 Beta")]
[assembly: AssemblyVersion("1.0.1.0")]
[assembly: AssemblyFileVersion("1.0.1.0")]
[assembly: AssemblyInformationalVersion("1.0.1 Beta")]

static class Program
{
    const string AppTitle = "WorkBuddy Codex 1.0.1 Beta";
    const string ResourceName = "payload.zip";

    [STAThread]
    static int Main(string[] args)
    {
        bool noOpen = false;
        bool noTray = false;
        bool extractOnly = false;
        foreach (string a in args)
        {
            if (a == "--no-open") noOpen = true;
            else if (a == "--no-tray") noTray = true;
            else if (a == "--extract-only") extractOnly = true;
            else if (a == "--help" || a == "-h" || a == "/?")
            {
                Application.EnableVisualStyles();
                MessageBox.Show(
                    "WorkBuddy Codex —— 在 Codex 里用 WorkBuddy 积分\n\n" +
                    "用法：双击运行即可。首次运行会解压到本机，然后启动本地桥和控制台，并在浏览器打开控制台页面。\n\n" +
                    "启动后：\n" +
                    "  1. 在控制台的「Codex 模型管理」里勾选想在 Codex 中出现的模型并应用；\n" +
                    "  2. 打开（或重启）Codex，在模型选择器里选择 WorkBuddy 提供的模型。\n\n" +
                    "可选参数（一般不用）：\n" +
                    "  --no-open        启动时不自动打开浏览器\n" +
                    "  --no-tray        不启动系统托盘图标\n" +
                    "  --extract-only   只解压载荷，不启动服务\n",
                    AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
        }

        try
        {
            string rootNotes;
            string root = SelectRoot(out rootNotes);
            if (root == null)
            {
                throw new Exception("找不到可写的数据目录。以下位置都不可写：\n" + rootNotes);
            }

            // 载荷指纹：同一份 exe 永远解压到同一个 versions\<hash> 目录；换了新 exe 则解压到新目录，不覆盖正在运行的旧文件。
            string hash;
            using (Stream s = OpenPayload())
            using (SHA256 sha = SHA256.Create())
            {
                byte[] h = sha.ComputeHash(s);
                hash = BitConverter.ToString(h).Replace("-", "").Substring(0, 16).ToLowerInvariant();
            }

            string versionDir = Path.Combine(root, "versions", hash);
            string readyFile = Path.Combine(versionDir, ".ready");
            string nodeExe = Path.Combine(versionDir, "runtime", "node.exe");
            string appDir = Path.Combine(versionDir, "app");
            string startScript = Path.Combine(appDir, "tools", "tray-start.mjs");

            if (!IsReady(readyFile, nodeExe, startScript))
            {
                Directory.CreateDirectory(root);
                using (Mutex m = new Mutex(false, "Local\\WorkBuddyCodexExtract-" + hash))
                {
                    bool owned = false;
                    try
                    {
                        try { owned = m.WaitOne(180000); }
                        catch (AbandonedMutexException) { owned = true; }
                        if (!owned) throw new Exception("等待解压锁超时（另一个 WorkBuddy Codex 正在解压？）");
                        if (!IsReady(readyFile, nodeExe, startScript))
                        {
                            string tmpZip = Path.Combine(root, "payload-" + hash + ".zip");
                            using (Stream s = OpenPayload())
                            using (FileStream fs = File.Create(tmpZip))
                            {
                                s.CopyTo(fs);
                            }
                            string tmpDir = versionDir + ".tmp-" + Process.GetCurrentProcess().Id;
                            if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
                            Directory.CreateDirectory(tmpDir);
                            ZipFile.ExtractToDirectory(tmpZip, tmpDir);
                            try { File.Delete(tmpZip); } catch { }
                            // 若目标目录已存在但不完整（上次半途失败），先清掉再换名
                            if (Directory.Exists(versionDir)) Directory.Delete(versionDir, true);
                            Directory.Move(tmpDir, versionDir);
                            File.WriteAllText(readyFile, hash + " " + DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ") + Environment.NewLine, Encoding.UTF8);
                        }
                    }
                    finally
                    {
                        if (owned) m.ReleaseMutex();
                    }
                }
            }

            if (extractOnly) return 0;

            if (!File.Exists(nodeExe)) throw new Exception("解压后缺少 runtime\\node.exe：" + nodeExe);
            if (!File.Exists(startScript)) throw new Exception("解压后缺少 app\\tools\\tray-start.mjs：" + startScript);

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = nodeExe;
            psi.Arguments = "\"" + startScript + "\"";
            psi.WorkingDirectory = appDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            // 用自带的 node，不依赖用户机器上的 node；去掉 NODE_OPTIONS，避免继承的调试/加载器参数把启动搞坏。
            psi.EnvironmentVariables.Remove("NODE_OPTIONS");
            psi.EnvironmentVariables["WORKBUDDY_NODE_EXE"] = nodeExe;
            if (noOpen) psi.EnvironmentVariables["WORKBUDDY_NO_OPEN"] = "1";
            if (noTray) psi.EnvironmentVariables["WORKBUDDY_NO_TRAY"] = "1";

            StringBuilder outBuf = new StringBuilder();
            StringBuilder errBuf = new StringBuilder();
            object gate = new object();
            int exitCode = -1;
            bool timedOut = false;

            using (Process p = new Process())
            {
                p.StartInfo = psi;
                p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null) lock (gate) { outBuf.AppendLine(e.Data); }
                };
                p.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null) lock (gate) { errBuf.AppendLine(e.Data); }
                };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                if (!p.WaitForExit(120000))
                {
                    timedOut = true;
                    try { p.Kill(); } catch { }
                }
                else
                {
                    p.WaitForExit(); // 等异步输出读完
                    exitCode = p.ExitCode;
                }
            }

            string stdout, stderr;
            lock (gate) { stdout = outBuf.ToString(); stderr = errBuf.ToString(); }

            string logDir = Path.Combine(root, "logs");
            Directory.CreateDirectory(logDir);
            string logPath = Path.Combine(logDir, "launcher.log");
            try
            {
                string stamp = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
                string entry = "[" + stamp + "] payload=" + hash + " exit=" + exitCode + (timedOut ? " (timeout)" : "") + Environment.NewLine +
                    (stdout.Length > 0 ? "--- stdout ---" + Environment.NewLine + stdout + Environment.NewLine : "") +
                    (stderr.Length > 0 ? "--- stderr ---" + Environment.NewLine + stderr + Environment.NewLine : "") +
                    Environment.NewLine;
                File.AppendAllText(logPath, entry, Encoding.UTF8);
            }
            catch { }

            if (timedOut)
            {
                ShowError("启动超时：本地服务在 120 秒内没有完成启动。\n\n" + Tail(stdout, 1200) + "\n" + Tail(stderr, 1200) + "\n\n日志：" + logPath + "\n请把日志发给提供者。");
                return 1;
            }
            if (exitCode != 0)
            {
                ShowError("WorkBuddy Codex 启动失败（退出码 " + exitCode + "）。\n\n" +
                    "输出：" + Tail(stdout, 1200) + "\n" + Tail(stderr, 1200) + "\n\n日志：" + logPath + "\n请把日志发给提供者。");
                return exitCode;
            }
            return 0;
        }
        catch (Exception ex)
        {
            LogError(ex);
            string hint = "";
            if (ex is UnauthorizedAccessException)
            {
                hint = "\n\n提示：如果这个 exe 放在受限制的目录里（例如 DSH 的工作区），请把它复制到桌面或别的普通目录后再运行。";
            }
            ShowError("WorkBuddy Codex 启动失败：\n" + ex.Message + "\n\n" + ex.GetType().FullName + hint);
            return 1;
        }
    }

    // 找一个真正可写的数据目录：优先 %LOCALAPPDATA%\WorkBuddy-Codex；
    // 如果当前进程被沙箱/策略限制（例如 exe 放在 DSH 工作区里运行），依次退到用户目录、Roaming、Temp、
    // 最后退到 exe 同目录下的 WorkBuddy-Codex-data（便携模式）。WORKBUDDY_CODEX_HOME 存在时只用它。
    static string SelectRoot(out string notes)
    {
        List<string> candidates = new List<string>();
        string env = Environment.GetEnvironmentVariable("WORKBUDDY_CODEX_HOME");
        if (!string.IsNullOrEmpty(env))
        {
            candidates.Add(env);
        }
        else
        {
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WorkBuddy-Codex"));
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".workbuddy-codex"));
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "WorkBuddy-Codex"));
            candidates.Add(Path.Combine(Path.GetTempPath(), "WorkBuddy-Codex"));
            try
            {
                candidates.Add(Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "WorkBuddy-Codex-data"));
            }
            catch { }
        }

        StringBuilder sb = new StringBuilder();
        foreach (string c in candidates)
        {
            if (string.IsNullOrEmpty(c)) continue;
            try
            {
                Directory.CreateDirectory(c);
                string probe = Path.Combine(c, ".write-test-" + Process.GetCurrentProcess().Id);
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                notes = sb.ToString();
                return c;
            }
            catch (Exception ex)
            {
                sb.AppendLine("  " + c + "  ->  " + ex.GetType().Name + ": " + ex.Message);
            }
        }
        notes = sb.ToString();
        return null;
    }

    static void LogError(Exception ex)
    {
        try
        {
            string text = "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] " + AppTitle + " launcher error\r\n" + ex.ToString() + "\r\n\r\n";
            List<string> targets = new List<string>();
            try { targets.Add(Path.Combine(Path.GetTempPath(), "WorkBuddy-Codex-launcher-error.log")); } catch { }
            try { targets.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WorkBuddy-Codex", "logs", "launcher-error.log")); } catch { }
            try { targets.Add(Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "WorkBuddy-Codex-launcher-error.log")); } catch { }
            foreach (string t in targets)
            {
                try
                {
                    string dir = Path.GetDirectoryName(t);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    File.AppendAllText(t, text, Encoding.UTF8);
                }
                catch { }
            }
        }
        catch { }
    }

    static Stream OpenPayload()
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName);
        if (s == null) throw new Exception("安装包损坏：缺少内嵌载荷（" + ResourceName + "）");
        return s;
    }

    static bool IsReady(string readyFile, string nodeExe, string startScript)
    {
        return File.Exists(readyFile) && File.Exists(nodeExe) && File.Exists(startScript);
    }

    static string Tail(string s, int n)
    {
        if (string.IsNullOrEmpty(s)) return "";
        s = s.Trim();
        if (s.Length <= n) return s;
        return s.Substring(s.Length - n);
    }

    static void ShowError(string text)
    {
        try
        {
            Application.EnableVisualStyles();
            MessageBox.Show(text, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        catch { }
    }
}
