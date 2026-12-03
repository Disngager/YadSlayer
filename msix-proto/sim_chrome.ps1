# Simulates Chrome's Windows native-messaging launch: resolve HKCU key -> manifest
# JSON -> "path", then run it the way Chrome does (cmd.exe /d /s /c "<path>" <origin>)
# with piped stdio, send one length-prefixed JSON message, read the reply.
param([string]$Name = 'com.empyreanlabs.protoa', [string]$Origin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/')
$k = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$Name"
$mf = (Get-ItemProperty $k -ErrorAction Stop).'(default)'
$m = Get-Content $mf -Raw | ConvertFrom-Json
"manifest: $mf"; "path: $($m.path)"
$psi = New-Object System.Diagnostics.ProcessStartInfo 'cmd.exe', ("/d /s /c `"`"$($m.path)`" $Origin`"")
$psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.CreateNoWindow = $true
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = [Diagnostics.Process]::Start($psi)
$body = [Text.Encoding]::UTF8.GetBytes('{"type":"ping","from":"sim_chrome"}')
$in = $p.StandardInput.BaseStream
$in.Write([BitConverter]::GetBytes($body.Length), 0, 4); $in.Write($body, 0, $body.Length); $in.Flush()
$out = $p.StandardOutput.BaseStream
$lb = New-Object byte[] 4; $got = 0; while ($got -lt 4) { $r = $out.Read($lb, $got, 4 - $got); if ($r -le 0) { break }; $got += $r }
if ($got -lt 4) { "NO REPLY"; exit 1 }
$n = [BitConverter]::ToInt32($lb, 0); $rb = New-Object byte[] $n; $got = 0
while ($got -lt $n) { $r = $out.Read($rb, $got, $n - $got); if ($r -le 0) { break }; $got += $r }
"reply ($([int]$sw.ElapsedMilliseconds) ms): " + [Text.Encoding]::UTF8.GetString($rb)
$in.Close(); if (-not $p.WaitForExit(3000)) { $p.Kill(); 'host did not exit on stdin close (killed)' } else { "host exited code $($p.ExitCode)" }
