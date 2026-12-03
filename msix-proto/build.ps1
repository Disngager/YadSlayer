# Builds the Native Messaging prototype host and two MSIX layouts:
#   A = unvirtualizedResources + desktop6 registry/file write virtualization disabled
#   B = plain full-trust MSIX (control: expect HKCU writes to be virtualized)
# Then registers both as loose packages (Developer Mode, no cert needed).
param([switch]$NoRegister)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$build = Join-Path $root 'build'
New-Item -ItemType Directory -Force $build, (Join-Path $root 'logs') | Out-Null

$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /target:exe /platform:x64 /optimize+ /out:"$build\nmhost.exe" "$root\src\nmhost.cs"
if ($LASTEXITCODE) { throw 'csc failed' }

Add-Type -AssemblyName System.Drawing
function New-Png($path, $size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::FromArgb(255, 20, 20, 20))
  $f = New-Object System.Drawing.Font 'Segoe UI', ([float]($size * 0.42)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
  $g.DrawString('YS', $f, [System.Drawing.Brushes]::OrangeRed, (New-Object System.Drawing.RectangleF 0, 0, $size, $size), $sf)
  $g.Dispose(); $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}

function Write-Layout($variant, $unvirt) {
  $lay = Join-Path $build "layout$variant"
  if (Test-Path $lay) { Remove-Item $lay -Recurse -Force }
  New-Item -ItemType Directory -Force "$lay\Assets" | Out-Null
  Copy-Item "$build\nmhost.exe" $lay
  Copy-Item "$root\assets\*.png" "$lay\Assets\"

  $alias = if ($variant -eq 'A') { 'yadslayer-host.exe' } else { 'yadslayer-host-b.exe' }
  $props = if ($unvirt) { @'
    <desktop6:RegistryWriteVirtualization>disabled</desktop6:RegistryWriteVirtualization>
    <desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>
'@ } else { '' }
  $cap = if ($unvirt) { '    <rescap:Capability Name="unvirtualizedResources"/>' } else { '' }

  @"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:uap3="http://schemas.microsoft.com/appx/manifest/uap/windows10/3"
  xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10"
  xmlns:desktop6="http://schemas.microsoft.com/appx/manifest/desktop/windows10/6"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap uap3 desktop desktop6 rescap">
  <Identity Name="EmpyreanLabs.YAdSlayerHelperProto$variant" Publisher="CN=EmpyreanLabsTest" Version="0.1.0.0" ProcessorArchitecture="x64"/>
  <Properties>
    <DisplayName>YAdSlayer Helper proto $variant</DisplayName>
    <PublisherDisplayName>Empyrean Labs</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
$props  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0"/>
  </Dependencies>
  <Resources><Resource Language="en-us"/></Resources>
  <Applications>
    <Application Id="Helper" Executable="nmhost.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="YAdSlayer Helper proto $variant" Description="Native Messaging prototype"
        BackgroundColor="transparent" Square150x150Logo="Assets\Square150.png" Square44x44Logo="Assets\Square44.png"/>
      <Extensions>
        <uap3:Extension Category="windows.appExecutionAlias" Executable="nmhost.exe" EntryPoint="Windows.FullTrustApplication">
          <uap3:AppExecutionAlias><desktop:ExecutionAlias Alias="$alias"/></uap3:AppExecutionAlias>
        </uap3:Extension>
      </Extensions>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust"/>
$cap
  </Capabilities>
</Package>
"@ | Set-Content -Encoding UTF8 "$lay\AppxManifest.xml"
  return $lay
}

$a = Write-Layout 'A' $true
$b = Write-Layout 'B' $false
"built: $a, $b"

if (-not $NoRegister) {
  foreach ($v in 'A','B') {
    Get-AppxPackage "EmpyreanLabs.YAdSlayerHelperProto$v" | Remove-AppxPackage -ErrorAction SilentlyContinue
    Add-AppxPackage -Register "$build\layout$v\AppxManifest.xml"
    "registered proto $v"
  }
  Get-AppxPackage EmpyreanLabs.YAdSlayerHelperProto* | Select Name, PackageFullName, InstallLocation | Format-List
}

