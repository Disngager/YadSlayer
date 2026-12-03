// YAdSlayer Helper — Native Messaging prototype host. EMPYREAN LABS.
// Modes:
//   nmhost.exe --register [--name host.name] [--origin chrome-extension://id/ ...]
//   nmhost.exe --unregister [--name host.name]
//   nmhost.exe --info
//   nmhost.exe chrome-extension://...   (launched by Chrome: stdio messaging loop)
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

class NmHost
{
    const string DEFAULT_NAME = "com.empyreanlabs.yadslayer";
    const string ALIAS = "yadslayer-host.exe";

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern int GetCurrentPackageFullName(ref int len, StringBuilder name);

    static string Pkg()
    {
        try {
            int len = 0;
            int rc = GetCurrentPackageFullName(ref len, null);
            if (rc == 15700) return null;          // APPMODEL_ERROR_NO_PACKAGE
            StringBuilder sb = new StringBuilder(len);
            rc = GetCurrentPackageFullName(ref len, sb);
            return rc == 0 ? sb.ToString() : null;
        } catch { return null; }
    }

    static string J(string s)
    {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        foreach (char c in s) {
            if (c == '\\') b.Append("\\\\");
            else if (c == '"') b.Append("\\\"");
            else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    static string Exe() { return System.Reflection.Assembly.GetEntryAssembly().Location; }
    static string LocalAppData() { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); }

    static void Log(string line)
    {
        try {
            string d = @"C:\YAdSlayer\msix-proto\logs";
            if (Directory.Exists(d))
                File.AppendAllText(Path.Combine(d, "host.log"),
                    DateTime.Now.ToString("HH:mm:ss.fff") + " pid=" + System.Diagnostics.Process.GetCurrentProcess().Id + " " + line + "\r\n");
        } catch { }
    }

    static string Arg(string[] a, string key, string def)
    {
        for (int i = 0; i < a.Length - 1; i++) if (a[i] == key) return a[i + 1];
        return def;
    }

    static int Main(string[] args)
    {
        Log("start pkg=" + (Pkg() ?? "-") + " exe=" + Exe() + " args=" + string.Join(" ", args));
        if (args.Length > 0 && args[0] == "--register") return Register(args);
        if (args.Length > 0 && args[0] == "--unregister") return Unregister(args);
        if (args.Length > 0 && args[0] == "--info") { Console.WriteLine(Info()); return 0; }
        return Loop();
    }

    static string Info()
    {
        return "{\"pkg\":" + J(Pkg()) + ",\"exe\":" + J(Exe()) + ",\"localAppData\":" + J(LocalAppData()) + "}";
    }

    static int Register(string[] args)
    {
        string name = Arg(args, "--name", DEFAULT_NAME);
        List<string> origins = new List<string>();
        for (int i = 0; i < args.Length - 1; i++) if (args[i] == "--origin") origins.Add(args[i + 1]);

        string la = LocalAppData();
        string dir = Path.Combine(la, "EmpyreanLabs\\YAdSlayer");
        Directory.CreateDirectory(dir);

        // Point Chrome at a stable path. Inside a package the real exe lives in a
        // versioned WindowsApps dir that changes on every update, so prefer the
        // App Execution Alias (stable, in %LOCALAPPDATA%\Microsoft\WindowsApps).
        string alias = Path.Combine(la, "Microsoft\\WindowsApps\\" + Arg(args, "--alias", ALIAS));
        string target = (Pkg() != null && File.Exists(alias)) ? alias : Exe();
        target = Arg(args, "--path", target);

        StringBuilder o = new StringBuilder();
        for (int i = 0; i < origins.Count; i++) { if (i > 0) o.Append(','); o.Append(J(origins[i])); }
        string json = "{\n  \"name\": " + J(name) + ",\n  \"description\": \"YAdSlayer Helper\",\n  \"path\": " + J(target) +
                      ",\n  \"type\": \"stdio\",\n  \"allowed_origins\": [" + o + "]\n}\n";
        string jsonPath = Path.Combine(dir, name + ".json");
        File.WriteAllText(jsonPath, json, new UTF8Encoding(false));

        foreach (string browser in new string[] { @"Software\Google\Chrome\NativeMessagingHosts\", @"Software\Microsoft\Edge\NativeMessagingHosts\" }) {
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(browser + name))
                k.SetValue("", jsonPath);
        }
        string rep = "{\"registered\":" + J(name) + ",\"manifest\":" + J(jsonPath) + ",\"path\":" + J(target) + ",\"pkg\":" + J(Pkg()) + "}";
        Log("register " + rep);
        Console.WriteLine(rep);
        return 0;
    }

    static int Unregister(string[] args)
    {
        string name = Arg(args, "--name", DEFAULT_NAME);
        foreach (string browser in new string[] { @"Software\Google\Chrome\NativeMessagingHosts\", @"Software\Microsoft\Edge\NativeMessagingHosts\" })
            try { Registry.CurrentUser.DeleteSubKeyTree(browser + name, false); } catch { }
        try { File.Delete(Path.Combine(LocalAppData(), "EmpyreanLabs\\YAdSlayer\\" + name + ".json")); } catch { }
        Console.WriteLine("{\"unregistered\":" + J(name) + "}");
        return 0;
    }

    static byte[] ReadN(Stream s, int n)
    {
        byte[] buf = new byte[n]; int got = 0;
        while (got < n) { int r = s.Read(buf, got, n - got); if (r <= 0) return null; got += r; }
        return buf;
    }

    static int Loop()
    {
        Stream inp = Console.OpenStandardInput();
        Stream outp = Console.OpenStandardOutput();
        int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
        while (true) {
            byte[] lb = ReadN(inp, 4);
            if (lb == null) break;
            int n = BitConverter.ToInt32(lb, 0);
            if (n <= 0 || n > 1024 * 1024) break;
            byte[] msg = ReadN(inp, n);
            if (msg == null) break;
            string req = Encoding.UTF8.GetString(msg);
            Log("msg " + req);
            string resp = "{\"ok\":true,\"pong\":true,\"pkg\":" + J(Pkg()) + ",\"exe\":" + J(Exe()) + ",\"pid\":" + pid + ",\"echo\":" + req + "}";
            byte[] rb = Encoding.UTF8.GetBytes(resp);
            outp.Write(BitConverter.GetBytes(rb.Length), 0, 4);
            outp.Write(rb, 0, rb.Length);
            outp.Flush();
        }
        Log("stdin closed, exit");
        return 0;
    }
}
