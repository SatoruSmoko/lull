$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "Could not find the .NET Framework C# compiler at $csc"
}

$source = Join-Path $root 'native\DisplayOff.cs'
$output = Join-Path $root 'native\DisplayOff.exe'

& $csc /nologo /optimize+ /target:winexe /platform:anycpu /out:$output $source
if ($LASTEXITCODE -ne 0) {
    throw "csc failed with exit code $LASTEXITCODE"
}

Write-Host "Built $output"
& $output --check
