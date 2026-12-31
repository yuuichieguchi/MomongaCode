param(
    [string]$BuildDir = "dist/desktop",
    [string]$OutDir = "dist/desktop"
)
$ErrorActionPreference = "Stop"

$ver = (Get-Content -Raw "packages/cli/package.json" | ConvertFrom-Json).version
$exeName = "MomongaCode-v$ver-windows-x64-setup.exe"
$outFile = Join-Path $OutDir $exeName
$nsiFile = (Resolve-Path "desktop/packaging/windows/momongacode-setup.nsi").Path
$absSrc = (Resolve-Path $BuildDir).Path
$absOut = [System.IO.Path]::GetFullPath($outFile)

makensis "/DVERSION=$ver" "/DSRC_DIR=$absSrc" "/DOUT_FILE=$absOut" $nsiFile
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $absOut).Hash.ToLowerInvariant()
"$hash  $exeName`n" | Set-Content -NoNewline -Encoding ASCII "$absOut.sha256"
Write-Host "Packaged $outFile"
