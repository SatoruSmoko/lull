$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "Could not find the .NET Framework C# compiler at $csc"
}

function Build-Helper($sourceName, $outputName, $extraArgs) {
    $source = Join-Path $root "native\$sourceName"
    $output = Join-Path $root "native\$outputName"
    $arguments = @('/nologo', '/optimize+', '/platform:anycpu', "/out:$output") + $extraArgs + @($source)
    & $csc @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "csc failed for $sourceName with exit code $LASTEXITCODE"
    }
    Write-Host "Built $output"
}

Build-Helper 'DisplayOff.cs' 'DisplayOff.exe' @('/target:winexe')
Build-Helper 'ProcessHelper.cs' 'ProcessHelper.exe' @('/target:exe', '/r:System.Management.dll')
Build-Helper 'InputHelper.cs' 'InputHelper.exe' @('/target:exe')
Build-Helper 'AppHelper.cs' 'AppHelper.exe' @('/target:exe', '/r:System.Drawing.dll')
Build-Helper 'DisplayState.cs' 'DisplayState.exe' @('/target:exe')
Build-Helper 'ThumbnailHelper.cs' 'ThumbnailHelper.exe' @('/target:exe', '/r:System.Drawing.dll')

& (Join-Path $root 'native\DisplayOff.exe') --check
& (Join-Path $root 'native\ProcessHelper.exe') --check
& (Join-Path $root 'native\InputHelper.exe') --check
& (Join-Path $root 'native\AppHelper.exe') --check
& (Join-Path $root 'native\DisplayState.exe') --check
& (Join-Path $root 'native\ThumbnailHelper.exe') --check
