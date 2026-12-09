[CmdletBinding()]
param(
    [string]$Zig,
    [string]$SdkHeaders,
    [string]$OutputDirectory = (Join-Path (Split-Path $PSScriptRoot -Parent) 'SonaDesk'),
    [string]$SigningScript
)

# Builds the portable folder: SonaDesk.exe with everything it needs inside,
# the voice isolation runtime and the third-party licences.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Build-Signing.ps1')
if ($SigningScript) { $SigningScript = (Resolve-Path -LiteralPath $SigningScript).Path }
$repository = Split-Path $PSScriptRoot -Parent
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path

& (Join-Path $PSScriptRoot 'Build.ps1') -Zig $Zig -SdkHeaders $SdkHeaders -SigningScript $SigningScript -OutputDirectory $OutputDirectory
& (Join-Path $PSScriptRoot 'Build-VoiceIsolation.ps1') -OutputDirectory (Join-Path $OutputDirectory 'voice-isolation')

$licenses = Join-Path $OutputDirectory 'licenses'
New-Item -ItemType Directory -Path $licenses -Force | Out-Null
$packages = Join-Path $env:USERPROFILE '.nuget\packages'
$project = [xml](Get-Content -LiteralPath (Join-Path $PSScriptRoot 'MicEffects.csproj') -Raw)
$webView2Version = $project.SelectSingleNode('/Project/PropertyGroup/WebView2Version').InnerText
foreach ($notice in @(
    @((Join-Path $repository 'LICENSE'), 'SonaDesk-LICENSE.txt'),
    @((Join-Path $repository 'docs\third-party\NAudio-LICENSE.txt'), 'NAudio-LICENSE.txt'),
    @((Join-Path $PSScriptRoot 'Vst3\LICENSE.txt'), 'VST3-SDK-LICENSE.txt'),
    @((Join-Path $packages "microsoft.web.webview2\$webView2Version\LICENSE.txt"), 'WebView2-SDK-LICENSE.txt'),
    @((Join-Path $PSScriptRoot 'Desktop\fonts\Inter-OFL.txt'), 'Inter-OFL.txt'),
    @((Join-Path $PSScriptRoot 'Desktop\fonts\IBM-Plex-Mono-OFL.txt'), 'IBM-Plex-Mono-OFL.txt'))) {
    if (!(Test-Path -LiteralPath $notice[0])) { throw "Missing licence file $($notice[0])" }
    Copy-Item -LiteralPath $notice[0] -Destination (Join-Path $licenses $notice[1]) -Force
}

if ($SigningScript) {
    $files = @(Get-ChildItem -LiteralPath $OutputDirectory -Recurse -File |
        Where-Object Extension -in '.exe', '.dll' | Select-Object -ExpandProperty FullName)
    Invoke-BuildSigning $SigningScript $files
}
Write-Output (Join-Path $OutputDirectory 'SonaDesk.exe')
