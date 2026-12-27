<#
.SYNOPSIS
  Zero-friction installer & updater for GuruBox (Stremio/Nuvio addon) on Windows.
  Runs the addon on THIS PC (your residential IP -- the IP providers accept),
  starts a free Cloudflare Quick Tunnel (HTTPS) so Nuvio/Stremio on your phone
  or TV can reach it from anywhere, and prints a ready-to-paste manifest URL.
  Because streams are resolved from your home IP, providers play INSIDE Nuvio
  instead of bouncing to a browser.
.EXAMPLE
  irm https://raw.githubusercontent.com/Antisocialdude/Edudlaicositnaa/main/scripts/install-windows.ps1 | iex
.NOTES
  Optional environment knobs:
    $env:ADDON_PORT       Port to run on (default 3000, or PORT= from existing .env)
    $env:ADDON_DIR        Install folder (default %LOCALAPPDATA%\gurubox-addon,
                          or the repo folder when run from a local clone)
    $env:ADDON_REPO       GitHub "owner/repo" to download (default Antisocialdude/Edudlaicositnaa)
    $env:DISABLE_TUNNEL=1 Skip the Cloudflare HTTPS tunnel (LAN/local URLs only)
    $env:UPDATE_TUNNEL=1  Force re-download of cloudflared
#>
$ErrorActionPreference = 'Stop'
# NOTE: never use `exit` in this script - when run via `irm ... | iex` it would
# terminate the user's PowerShell host/window and swallow all output. Use `return`.

$Repo       = if ($env:ADDON_REPO) { $env:ADDON_REPO } else { 'Antisocialdude/Edudlaicositnaa' }
$Branch     = 'main'
$EnableTunnel = ($env:DISABLE_TUNNEL -ne '1')

# If run from a local clone (directly or via start-windows.bat), install in place.
$LocalCheckout = $null
if ($PSScriptRoot) {
    foreach ($cand in @($PSScriptRoot, (Split-Path $PSScriptRoot -Parent))) {
        if ($cand -and (Test-Path (Join-Path $cand 'package.json'))) { $LocalCheckout = $cand; break }
    }
}
$InstallDir = if ($env:ADDON_DIR) { $env:ADDON_DIR }
              elseif ($LocalCheckout) { $LocalCheckout }
              else { Join-Path $env:LOCALAPPDATA 'gurubox-addon' }
$ManagedInstall = (-not $LocalCheckout) -and (-not $env:ADDON_DIR)

$CloudflaredPath = Join-Path $InstallDir 'cloudflared.exe'
$EnvPath         = Join-Path $InstallDir '.env'
$LogPath         = Join-Path $InstallDir 'addon.log'
$ErrLogPath      = Join-Path $InstallDir 'addon.err.log'
$TunnelLogPath   = Join-Path $InstallDir 'tunnel.log'
$TunnelErrPath   = Join-Path $InstallDir 'tunnel.err.log'

# Effective port: explicit env > existing .env > 3000
$Port = 3000
if ($env:ADDON_PORT) {
    $Port = [int]$env:ADDON_PORT
} elseif (Test-Path $EnvPath) {
    $portLine = Select-String -Path $EnvPath -Pattern '^PORT=(\d+)' | Select-Object -First 1
    if ($portLine) { $Port = [int]$portLine.Matches[0].Groups[1].Value }
}

function New-RandomHex64 {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Invoke-FileDownload {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
        & curl.exe -fSL --retry 3 --retry-delay 2 -o $Destination $Url
        if ($LASTEXITCODE -ne 0) { throw "Download failed (curl exit $LASTEXITCODE) for $Url" }
    } else {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $Url -OutFile $Destination -UseBasicParsing
    }
}

function Invoke-SpeedGuardedDownload {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    # Abort if throughput collapses (broken IPv6 route / throttled CDN edge
    # can crawl at a few KB/s for hours) so callers can fall back to another
    # source instead of appearing stuck. Partial files are removed.
    if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
        & curl.exe -fSL --retry 2 --retry-delay 2 --speed-limit 20480 --speed-time 20 -o $Destination $Url
        if ($LASTEXITCODE -ne 0) {
            Remove-Item $Destination -Force -ErrorAction SilentlyContinue
            return $false
        }
    } else {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -Uri $Url -OutFile $Destination -UseBasicParsing
        } catch {
            Remove-Item $Destination -Force -ErrorAction SilentlyContinue
            return $false
        }
    }
    $size = (Get-Item $Destination -ErrorAction SilentlyContinue).Length
    if (-not $size -or $size -lt 5MB) {
        Remove-Item $Destination -Force -ErrorAction SilentlyContinue
        return $false
    }
    return $true
}

function Get-LanIPv4 {
    try {
        $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
            Sort-Object RouteMetric, InterfaceMetric | Select-Object -First 1
        if ($route) {
            $ip = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
                Select-Object -First 1 -ExpandProperty IPAddress
            if ($ip) { return $ip }
        }
        $fallback = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
            Select-Object -First 1 -ExpandProperty IPAddress
        if ($fallback) { return $fallback }
    } catch {}
    return $null
}

function Stop-OldInstance {
    # Stop a previous GuruBox server listening on our port (only ours: the
    # process command line references server.ts or our install folder).
    try {
        $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        foreach ($c in $conns) {
            $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
            if ($procInfo -and ($procInfo.CommandLine -like '*server.ts*' -or $procInfo.CommandLine -like "*$InstallDir*")) {
                Write-Host '[*] Stopping previous GuruBox instance...' -ForegroundColor Yellow
                Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
            }
        }
        if ($conns) { Start-Sleep -Milliseconds 500 }
    } catch {}
    # Stop only our managed cloudflared (never unrelated tunnels).
    try {
        $managedTunnels = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.ExecutablePath -eq $CloudflaredPath -or $_.CommandLine -like "*127.0.0.1:$Port*" }
        foreach ($t in $managedTunnels) {
            Stop-Process -Id $t.ProcessId -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

# --- Node.js (required; auto-install via winget when missing) ----------------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host '[*] Node.js not found - installing via winget...' -ForegroundColor Cyan
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements | Out-Null
        $env:PATH = [Environment]::GetEnvironmentVariable('PATH', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('PATH', 'User')
    }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Host '[!] Node.js is required. Install it from https://nodejs.org (LTS) and re-run this command.' -ForegroundColor Red
        return
    }
}
$nodeVer = (& node --version) -replace '^v', ''
Write-Host "[OK] Node.js $nodeVer" -ForegroundColor Green
$nodeParts = $nodeVer.Split('.')
$nodeMajor = [int]$nodeParts[0]
$nodeMinor = [int]$nodeParts[1]
if ($nodeMajor -lt 20 -or ($nodeMajor -eq 20 -and $nodeMinor -lt 19)) {
    Write-Host '[!] Warning: Node ^20.19 / 22.12+ is recommended (the build tooling needs it). If the build fails below, upgrade Node LTS from https://nodejs.org' -ForegroundColor Yellow
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

# --- Fetch/update sources (managed installs only; local clones install in place)
if ($ManagedInstall) {
    Stop-OldInstance
    $ZipUrl = "https://codeload.github.com/$Repo/zip/refs/heads/$Branch"
    $ZipPath = Join-Path $env:TEMP 'gurubox-addon.zip'
    $ExtractDir = Join-Path $env:TEMP 'gurubox-addon-extract'
    Write-Host "[*] Downloading latest GuruBox from $ZipUrl ..." -ForegroundColor Cyan
    try {
        Invoke-FileDownload -Url $ZipUrl -Destination $ZipPath
    } catch {
        Write-Host "[!] $($_.Exception.Message)" -ForegroundColor Red
        Write-Host '[!] If this repo is private, GitHub returns 404 for unauthenticated downloads.' -ForegroundColor Yellow
        Write-Host '[!] Fix: make the repo public (Settings -> General -> Danger Zone), or download the' -ForegroundColor Yellow
        Write-Host '[!] repo ZIP while logged in, unzip it, and double-click start-windows.bat instead.' -ForegroundColor Yellow
        return
    }
    if (Test-Path $ExtractDir) { Remove-Item $ExtractDir -Recurse -Force }
    Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
    $srcDir = Get-ChildItem $ExtractDir -Directory | Select-Object -First 1
    if (-not $srcDir) { Write-Host '[!] Downloaded archive had no source folder. Aborting.' -ForegroundColor Red; return }
    # Copy over everything except volatile stuff (deps, build output, our .env, tunnel binary).
    & robocopy $srcDir.FullName $InstallDir /E /XD node_modules dist .git /XF .env /NFL /NDL /NJH /NJS /R:2 /W:2 | Out-Null
    if ($LASTEXITCODE -ge 8) { Write-Host "[!] Copying addon files failed (robocopy exit $LASTEXITCODE). Aborting." -ForegroundColor Red; return }
    Write-Host "[OK] GuruBox sources ready at $InstallDir" -ForegroundColor Green
} else {
    Stop-OldInstance
    Write-Host "[*] Using local GuruBox checkout at $InstallDir" -ForegroundColor Cyan
}

# --- .env: create on first install, preserve (and backfill secret) afterwards
if (Test-Path $EnvPath) {
    Write-Host "[*] Keeping existing .env at $EnvPath" -ForegroundColor Green
    if (-not (Select-String -Path $EnvPath -Pattern '^PROXY_SECRET=\S+' -Quiet)) {
        Add-Content -Path $EnvPath -Value "PROXY_SECRET=$(New-RandomHex64)"
        Write-Host '[*] Added a generated PROXY_SECRET to .env' -ForegroundColor Cyan
    }
} else {
    $envContent = @"
PORT=$Port
NODE_ENV=production
PROXY_SECRET=$(New-RandomHex64)
"@
    Set-Content -Path $EnvPath -Value $envContent -Encoding UTF8
    Write-Host "[*] Created .env with a new PROXY_SECRET at $EnvPath" -ForegroundColor Green
}

# --- Dependencies + production build ------------------------------------------
function Install-RolldownBinding {
    # Work around npm's optional-dependencies bug (npm/cli#4828): the
    # platform-native Rolldown binding that Vite 8 needs is sometimes
    # skipped during install. Install it explicitly (best effort).
    $pkgJson = Join-Path $InstallDir 'node_modules\rolldown\package.json'
    if (-not (Test-Path $pkgJson)) { return }
    $archMap = @{ 'AMD64' = 'x64'; 'ARM64' = 'arm64' }
    $arch = $archMap[$env:PROCESSOR_ARCHITECTURE]
    if (-not $arch) { return }
    $ver = $null
    try { $ver = (Get-Content $pkgJson -Raw | ConvertFrom-Json).version } catch {}
    $bindingPkg = "@rolldown/binding-win32-$arch-msvc"
    if ($ver) { $bindingPkg = "$bindingPkg@$ver" }
    Write-Host "[*] Ensuring native binding $bindingPkg ..." -ForegroundColor Cyan
    & npm install --no-save --legacy-peer-deps $bindingPkg
}

Push-Location $InstallDir
try {
    Write-Host '[*] Installing dependencies (first run can take a minute)...' -ForegroundColor Cyan
    & npm install --legacy-peer-deps --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Write-Host '[!] npm install failed. See errors above.' -ForegroundColor Red; return }
    Install-RolldownBinding

    Write-Host '[*] Building web UI...' -ForegroundColor Cyan
    & npm run build
    if ($LASTEXITCODE -ne 0) {
        # Rolldown (Vite 8) native binding missing = classic npm optional-deps
        # bug, often from an interrupted first install. Clean-reinstall once.
        Write-Host '[!] Build failed - likely a broken/interrupted npm install (missing native binding). Cleaning node_modules + lockfile and retrying once...' -ForegroundColor Yellow
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue node_modules, package-lock.json
        & npm install --legacy-peer-deps --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) {
            Write-Host '[!] Reinstall failed - continuing anyway (addon API + streams still work; only the pretty web page is missing).' -ForegroundColor Yellow
        } else {
            Install-RolldownBinding
            & npm run build
            if ($LASTEXITCODE -ne 0) {
                Write-Host '[!] UI build still failing - continuing anyway (addon API + streams still work; only the pretty web page is missing).' -ForegroundColor Yellow
            }
        }
    }
} finally {
    Pop-Location
}

# --- Allow inbound TCP $Port on Private (Home) networks if running elevated --
$fwConfigured = $false
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($isAdmin) {
    if (-not (Get-NetFirewallRule -DisplayName 'GuruBox Addon' -ErrorAction SilentlyContinue)) {
        New-NetFirewallRule -DisplayName 'GuruBox Addon' -Direction Inbound -Protocol TCP -LocalPort $Port -Profile Private -Action Allow | Out-Null
        Write-Host "[*] Added Windows Firewall rule for TCP port $Port (Private/Home network)" -ForegroundColor Green
    }
    $fwConfigured = $true
}

# --- Start the addon ------------------------------------------------------------
Write-Host '[*] Starting GuruBox addon in the background...' -ForegroundColor Cyan
$proc = Start-Process -FilePath $env:COMSPEC -ArgumentList '/c', 'npx tsx server.ts' `
    -WorkingDirectory $InstallDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $LogPath `
    -RedirectStandardError $ErrLogPath `
    -PassThru

Start-Sleep -Seconds 1
if ($proc.HasExited) {
    Write-Host "[!] Addon exited early (code $($proc.ExitCode)). Last log lines:" -ForegroundColor Red
    Get-Content $ErrLogPath -Tail 20 -ErrorAction SilentlyContinue | Write-Host
    return
}

$healthy = $false
for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Milliseconds 500
    if ($proc.HasExited) { break }
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 2
        if ($r.StatusCode -eq 200) { $healthy = $true; break }
    } catch {}
}
if (-not $healthy) {
    Write-Host "[!] Addon did not become healthy on port $Port. Last log lines:" -ForegroundColor Red
    Get-Content $ErrLogPath -Tail 20 -ErrorAction SilentlyContinue | Write-Host
    return
}
Write-Host "[OK] Addon healthy on port $Port" -ForegroundColor Green

# --- Optional built-in Cloudflare Quick Tunnel (default: enabled) -------------
$TunnelUrl = $null
$TunnelPid = $null
if ($EnableTunnel) {
    $hasLocalBinary = (Test-Path $CloudflaredPath) -and ((Get-Item $CloudflaredPath -ErrorAction SilentlyContinue).Length -ge 5MB)
    if (-not $hasLocalBinary -or $env:UPDATE_TUNNEL -eq '1') {
        Write-Host '[*] Downloading Cloudflare Tunnel (cloudflared) for universal HTTPS access...' -ForegroundColor Cyan
        $CfUrls = @(
            'https://downloads.cloudflare.com/cloudflared/cloudflared-windows-amd64.exe',
            'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
        )
        $downloaded = $false
        foreach ($u in $CfUrls) {
            if (Invoke-SpeedGuardedDownload -Url $u -Destination $CloudflaredPath) { $downloaded = $true; break }
            Write-Host "[!] Download from that source was too slow/failed - trying next source..." -ForegroundColor Yellow
        }
        if (-not $downloaded -and (Get-Command winget -ErrorAction SilentlyContinue)) {
            Write-Host '[*] Trying winget (Cloudflare.cloudflared)...' -ForegroundColor Cyan
            winget install --id Cloudflare.cloudflared -e --accept-package-agreements --accept-source-agreements | Out-Null
            $env:PATH = [Environment]::GetEnvironmentVariable('PATH', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('PATH', 'User')
            $cfCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
            if ($cfCmd) { $CloudflaredPath = $cfCmd.Source; $downloaded = $true }
        }
        if (-not $downloaded) {
            Write-Host '[!] Could not download cloudflared. Continuing with local/LAN URLs only (same-Wi-Fi Nuvio access still works in-app).' -ForegroundColor Yellow
        }
    }

    if (Test-Path $CloudflaredPath) {
        Remove-Item $TunnelLogPath, $TunnelErrPath -ErrorAction SilentlyContinue
        Write-Host '[*] Starting Cloudflare HTTPS Tunnel (takes ~5 seconds)...' -ForegroundColor Cyan
        $tunnelProc = Start-Process -FilePath $CloudflaredPath `
            -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://127.0.0.1:$Port") `
            -WorkingDirectory $InstallDir `
            -WindowStyle Hidden `
            -RedirectStandardOutput $TunnelLogPath `
            -RedirectStandardError $TunnelErrPath `
            -PassThru
        $TunnelPid = $tunnelProc.Id

        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 500
            if ($tunnelProc.HasExited) { break }
            foreach ($logFile in @($TunnelErrPath, $TunnelLogPath)) {
                if (Test-Path $logFile) {
                    $content = Get-Content -Path $logFile -Raw -ErrorAction SilentlyContinue
                    if ($content -match '(https://[a-z0-9-]+\.trycloudflare\.com)') {
                        $TunnelUrl = $Matches[1]
                        break
                    }
                }
            }
            if ($TunnelUrl) { break }
        }
    }
}

$LanIp = Get-LanIPv4
Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host " Running! (listening on 0.0.0.0:$Port)" -ForegroundColor Green
if ($TunnelUrl) {
    Write-Host ''
    Write-Host ' [BEST] Universal HTTPS URL (Nuvio & Stremio on PC, Phone, TV):' -ForegroundColor Cyan
    Write-Host "   $TunnelUrl/manifest.json" -ForegroundColor White
    Write-Host "   Paste this into Nuvio: Settings -> Addons -> Add. Streams resolve" -ForegroundColor Gray
    Write-Host "   from THIS PC's IP and play INSIDE Nuvio." -ForegroundColor Gray
    Write-Host "   (Tunnel PID $TunnelPid - note: the free Quick Tunnel URL resets on PC reboot)" -ForegroundColor DarkGray
    Write-Host ''
} elseif ($EnableTunnel) {
    Write-Host " [!] Tunnel URL not ready yet. Check: $TunnelErrPath" -ForegroundColor Yellow
}
Write-Host " This PC URL (Nuvio/Stremio)   : http://127.0.0.1:$Port/manifest.json" -ForegroundColor White
if ($LanIp) {
    Write-Host " Home Wi-Fi LAN (Nuvio/HTTP)   : http://${LanIp}:$Port/manifest.json" -ForegroundColor Gray
}
Write-Host " Health check                  : http://127.0.0.1:$Port/health" -ForegroundColor Gray
Write-Host " Logs                          : $LogPath" -ForegroundColor Gray
Write-Host " Install folder                : $InstallDir" -ForegroundColor Gray
Write-Host " Stop addon (frees port $Port)   : Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess | ForEach-Object { Stop-Process -Id `$_ -Force }" -ForegroundColor Gray
Write-Host " Stop tunnel                   : Stop-Process -Name cloudflared -ErrorAction SilentlyContinue" -ForegroundColor Gray
Write-Host ' Privacy                       : Keep your tunnel URL private - anyone with it uses your instance.' -ForegroundColor Yellow
if (-not $fwConfigured -and $LanIp) {
    Write-Host ''
    Write-Host ' [!] If LAN devices cannot connect, run once in Admin PowerShell:' -ForegroundColor Yellow
    Write-Host "     New-NetFirewallRule -DisplayName 'GuruBox Addon' -Direction Inbound -Protocol TCP -LocalPort $Port -Profile Private -Action Allow" -ForegroundColor Yellow
}
Write-Host ' Re-run this script anytime to update or get a fresh HTTPS URL.' -ForegroundColor Gray
Write-Host '============================================================' -ForegroundColor Green
