#Requires -Version 7.0
# Build a self-contained, offline demo using the installed official Windows x64 runtime.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $node = (Get-Command node.exe).Source
    $version = & $node --version
    if ((& $node -p 'process.arch') -ne 'x64' -or $version -notmatch '^v\d+\.\d+\.\d+$') {
        throw 'This kit requires Node.js for Windows x64.'
    }
    $signature = Get-AuthenticodeSignature -FilePath $node
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'OpenJS Foundation') {
        throw 'Expected a signed OpenJS Foundation runtime.'
    }
    $sha = (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash
    $checksums = Invoke-RestMethod -Uri "https://nodejs.org/download/release/$version/SHASUMS256.txt" -TimeoutSec 30
    if ($checksums -notmatch "(?im)^$sha\s+win-x64/node\.exe\s*$") {
        throw 'The installed runtime did not match the Node.js release checksum.'
    }

    $folder = Join-Path $PWD ('artifacts/windows-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
    $kit = Join-Path $folder 'CrowdCompute'
    foreach ($name in @('runtime','node_modules','licenses','scripts','src')) {
        New-Item -ItemType Directory -Path (Join-Path $kit $name) | Out-Null
    }
    Copy-Item -LiteralPath $node -Destination "$kit/runtime/node.exe"
    Invoke-WebRequest -Uri "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" -OutFile "$kit/runtime/LICENSE" -TimeoutSec 30
    if ((Get-FileHash -LiteralPath "$kit/runtime/node.exe").Hash -ne $sha) { throw 'Runtime changed while packaging.' }

    # Copy a fixed list. Certificates, room data, caches and local settings stay on the build machine.
    Copy-Item -LiteralPath 'dist','server' -Destination $kit -Recurse
    Copy-Item -LiteralPath 'node_modules/ws','node_modules/pngjs' -Destination "$kit/node_modules" -Recurse
    Copy-Item -LiteralPath 'src/shared.ts','src/check.ts','src/evidence.ts','src/film.ts','src/render' -Destination "$kit/src" -Recurse
    Copy-Item -LiteralPath 'scripts/verify.ts' -Destination "$kit/scripts"
    Copy-Item -LiteralPath 'docs/CrowdCompute-Stage-Guide.pdf','Start-CrowdCompute.cmd' -Destination $kit
    '{"name":"crowdcompute-event","type":"module","private":true}' | Set-Content -LiteralPath "$kit/package.json"
    $notices = @{
        'qrcode' = 'qrcode/license'
        'dijkstrajs' = 'dijkstrajs/LICENSE.md'
        'vite' = 'vite/LICENSE.md'
        'newsreader' = '@fontsource-variable/newsreader/LICENSE'
        'dm-sans' = '@fontsource-variable/dm-sans/LICENSE'
        'ibm-plex-mono' = '@fontsource/ibm-plex-mono/LICENSE'
    }
    foreach ($notice in $notices.GetEnumerator()) {
        Copy-Item -LiteralPath (Join-Path 'node_modules' $notice.Value) -Destination "$kit/licenses/$($notice.Key).txt"
    }
    @(
        'CrowdCompute for Windows x64'
        ''
        'Extract the entire ZIP. Double-click Start-CrowdCompute.cmd and leave the console open.'
        'If needed, open http://127.0.0.1:4173/ in a browser. Press Ctrl+C in the console to stop.'
        'If another app uses 4173, open PowerShell in this folder and run the next two lines.'
        '$env:CROWD_LOCAL_PORT = ''4174'''
        '.\Start-CrowdCompute.cmd'
        ''
        '1. Pick a model, then Create a room.'
        '2. Choose Open contributor window to test on one computer. Keep both windows visible.'
        '   For phones, choose Share on Wi-Fi, then Enable Wi-Fi and scan the new QR.'
        '   Use a trusted network. This temporary HTTP link is unencrypted.'
        '3. Tap Join on a volunteer device, then Start render on the presenter.'
        '4. Try Show my work and Spotlight. Freeze at full coverage and request a close-up.'
        '5. Finish and save the PNG and Evidence JSON after the checks complete.'
        ''
        'To verify an export offline, open PowerShell in this folder and run'
        '.\runtime\node.exe --experimental-strip-types .\scripts\verify.ts ".\run.json" --pixels'
        'Replace run.json with your exported file. Check completion, verdict and pixels.pass.'
        ''
        "Included runtime $version. Node license is under runtime, other notices under licenses and node_modules."
        'Source, measurements and setup guide are at https://github.com/kg290/CrowdCompute'
    ) | Set-Content -LiteralPath "$kit/Read me.txt"
    $zip = Join-Path $folder 'CrowdCompute-Windows-x64.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($kit, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
    Write-Output $zip
} finally {
    Pop-Location
}
