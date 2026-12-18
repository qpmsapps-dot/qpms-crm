# Windows PowerShell 5.1. Run only after the matching server release is live.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-fA-F0-9]{40}$')]
    [string] $Commit,
    [string] $Repo = 'D:\QPMS_CRM',
    [string] $ReferenceApk
)

$ErrorActionPreference = 'Stop'
$client = Join-Path $Repo 'Client_Ticketing_App'
$defines = '.env.gurukulam-client-live.json'
$outputDir = Join-Path $client 'build\app\outputs\flutter-apk'
$outputApk = Join-Path $outputDir 'myQPMS-Client-Gurukulam-1.0.8-2026121808.apk'
if (-not $ReferenceApk) {
    $ReferenceApk = Join-Path $outputDir 'myQPMS-Client-MapleGrove-1.0.4-2026121804.apk'
}

function Require-File([string] $Path, [string] $Message) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw $Message }
}
function Require-Success([int] $Code, [string] $Step) {
    if ($Code -ne 0) { throw "$Step failed (exit $Code). No new release APK was published." }
}
function Get-Signers([string] $Apk) {
    $lines = & $script:apkSigner verify --print-certs $Apk
    Require-Success $LASTEXITCODE 'APK signature verification'
    $signers = @($lines | ForEach-Object {
        if ($_ -match '^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F]{64})\s*$') {
            $Matches[1].ToLowerInvariant()
        }
    } | Sort-Object)
    if ($signers.Count -eq 0) { throw 'No APK signer SHA-256 fingerprint was reported.' }
    $signers
}

Require-File (Join-Path $client 'pubspec.yaml') 'Client_Ticketing_App was not found in the expected checkout.'
Require-File (Join-Path $client $defines) "The local Client build file $defines is missing. Do not paste it into chat."
Require-File $ReferenceApk 'The approved reference APK is missing. Point -ReferenceApk at an original signed Client APK with the approved signer.'
if (Test-Path -LiteralPath $outputApk) { throw "An APK already exists at $outputApk. Move it elsewhere before running this script again." }
$ReferenceApk = (Resolve-Path -LiteralPath $ReferenceApk).ProviderPath
$cfg = Get-Content -Raw -LiteralPath (Join-Path $client $defines) | ConvertFrom-Json
if ([string]$cfg.BACKEND_API_URL -notmatch '^https://myqpms-crm-back-end-production\.up\.railway\.app/?$' -or
    -not $cfg.SUPABASE_URL -or -not $cfg.SUPABASE_ANON_KEY) {
    throw "$defines must contain the approved live Client API and Supabase settings."
}

$git = (Get-Command git -ErrorAction Stop).Source
$flutter = (Get-Command flutter -ErrorAction Stop).Source
$sdkCandidates = @($env:ANDROID_SDK_ROOT, $env:ANDROID_HOME)
if ($env:LOCALAPPDATA) { $sdkCandidates += (Join-Path $env:LOCALAPPDATA 'Android\Sdk') }
$props = Join-Path $client 'android\local.properties'
if (Test-Path -LiteralPath $props -PathType Leaf) {
    $sdkSetting = Get-Content -LiteralPath $props | Where-Object { $_ -match '^\s*sdk\.dir\s*=' } | Select-Object -First 1
    if ($sdkSetting) { $sdkCandidates += (($sdkSetting -replace '^\s*sdk\.dir\s*=\s*','').Replace('\:', ':').Replace('\\','\')) }
}
$script:apkSigner = $null
$aapt = $null
foreach ($sdk in $sdkCandidates) {
    if (-not $sdk) { continue }
    $buildTools = Join-Path $sdk 'build-tools'
    if (-not (Test-Path -LiteralPath $buildTools -PathType Container)) { continue }
    $versionDirs = Get-ChildItem -LiteralPath $buildTools -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending
    foreach ($dir in $versionDirs) {
        $candidateSigner = Join-Path $dir.FullName 'apksigner.bat'
        $candidateAapt = Join-Path $dir.FullName 'aapt.exe'
        if ((Test-Path -LiteralPath $candidateSigner -PathType Leaf) -and (Test-Path -LiteralPath $candidateAapt -PathType Leaf)) {
            $script:apkSigner = $candidateSigner
            $aapt = $candidateAapt
            break
        }
    }
    if ($script:apkSigner) { break }
}
if (-not $script:apkSigner) { throw 'Android SDK Build-Tools with apksigner and aapt were not found.' }
$approvedSigners = @(Get-Signers $ReferenceApk)

Write-Host 'Fetching GitHub main without changing your local checkout...'
& $git -C $Repo fetch origin main
Require-Success $LASTEXITCODE 'Git fetch'
& $git -C $Repo merge-base --is-ancestor $Commit FETCH_HEAD
if ($LASTEXITCODE -ne 0) { throw 'That exact release commit is not on the fetched GitHub main branch. Stop and confirm the approved release commit.' }

$overlay = @(
    'Client_Ticketing_App/lib/app/app.dart',
    'Client_Ticketing_App/lib/features/auth/login_screen.dart',
    'Client_Ticketing_App/lib/features/raise_ticket/gurukulam_requester_screen.dart',
    'Client_Ticketing_App/lib/features/raise_ticket/gurukulam_supplies.dart'
)
$work = Join-Path ([IO.Path]::GetTempPath()) ('QPMS-1808-' + [guid]::NewGuid().ToString('N').Substring(0,12))
$buildClient = Join-Path $work 'client'
$bundle = Join-Path $work 'release-source.zip'
$overlayDir = Join-Path $work 'overlay'

[void](New-Item -ItemType Directory -Path $work)
try {
    Write-Host 'Copying your working Client app and local signing setup to a temporary build folder...'
    & robocopy.exe $client $buildClient /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XD '.git' 'build' '.dart_tool' '.gradle' | Out-Host
    if ($LASTEXITCODE -ge 8) { throw "The temporary Client copy failed (robocopy $LASTEXITCODE)." }

    & $git -C $Repo archive --format=zip "--output=$bundle" $Commit -- @overlay
    Require-Success $LASTEXITCODE 'Archive exact release source'
    Expand-Archive -LiteralPath $bundle -DestinationPath $overlayDir
    foreach ($file in $overlay) {
        $source = Join-Path $overlayDir $file
        $destination = Join-Path $buildClient ($file.Substring('Client_Ticketing_App/'.Length))
        Require-File $source "The approved Git commit does not contain $file."
        [void](New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force)
        Copy-Item -LiteralPath $source -Destination $destination -Force
    }
    $requester = Get-Content -Raw -LiteralPath (Join-Path $buildClient 'lib\features\raise_ticket\gurukulam_requester_screen.dart')
    if ($requester -notmatch 'maple-grove-password' -or $requester -notmatch 'Confirm Closure' -or $requester -notmatch 'Closed Tickets') {
        throw 'Expected Maple Grove login and ticket closure screens were not found. Check the approved commit before building.'
    }

    Write-Host 'Building signed Client APK 1.0.8 (2026121808)...'
    $buildArgs = @(
        'build', 'apk', '--release',
        '--build-name=1.0.8', '--build-number=2026121808',
        "--dart-define-from-file=$defines",
        '--dart-define=ENABLE_GURUKULAM_TICKETING=true',
        '--dart-define=GURUKULAM_REQUESTER_DEVICE_ENROLLMENT=true',
        '--dart-define=ENABLE_GURUKULAM_CLIENT_REVIEW=true',
        '--dart-define=ENABLE_GURUKULAM_MONTHLY_SUPPLIES=true'
    )
    Push-Location $buildClient
    try {
        & $flutter @buildArgs
        Require-Success $LASTEXITCODE 'Flutter release build'
    } finally { Pop-Location }

    $built = Join-Path $buildClient 'build\app\outputs\flutter-apk\app-release.apk'
    Require-File $built 'Flutter did not produce the expected app-release.apk.'
    $actualSigners = @(Get-Signers $built)
    if (($approvedSigners -join ',') -ne ($actualSigners -join ',')) {
        throw 'The APK signature differs from the approved Client APK. No new release APK was published.'
    }
    $badging = & $aapt dump badging $built
    Require-Success $LASTEXITCODE 'APK package inspection'
    $packageLine = $badging | Where-Object { $_ -like 'package:*' } | Select-Object -First 1
    if ($packageLine -notmatch "^package: name='com\.qpms\.clientticketing' versionCode='2026121808' versionName='1\.0\.8'") {
        throw 'APK package or version is incorrect. No new release APK was published.'
    }
    [void](New-Item -ItemType Directory -Path $outputDir -Force)
    [IO.File]::Copy($built, $outputApk, $false)
    Write-Host "`nVerified APK: $outputApk"
    Write-Host "SHA-256: $((Get-FileHash -LiteralPath $outputApk -Algorithm SHA256).Hash)"
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
