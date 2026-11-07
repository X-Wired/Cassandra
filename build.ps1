#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

function Invoke-BuildCommand {
    param([string]$Program, [string[]]$Arguments)

    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Program $($Arguments -join ' ') failed with exit code $LASTEXITCODE."
    }
}

function Get-CargoTargetDirectory {
    param([string]$Manifest)

    $metadata = Invoke-BuildCommand 'cargo' @('metadata', '--manifest-path', $Manifest, '--locked', '--no-deps', '--format-version', '1')
    ($metadata | ConvertFrom-Json).target_directory
}

$cliManifest = Join-Path $PSScriptRoot 'Cargo.toml'
$desktopDirectory = Join-Path $PSScriptRoot 'apps/desktop'
$desktopManifest = Join-Path $desktopDirectory 'src-tauri/Cargo.toml'
$binDirectory = Join-Path $PSScriptRoot 'bin'

Push-Location -LiteralPath $PSScriptRoot
try {
    $cliTarget = Get-CargoTargetDirectory $cliManifest
    Invoke-BuildCommand 'cargo' @('build', '--locked', '--release', '--bin', 'cassandra')

    Push-Location -LiteralPath $desktopDirectory
    try {
        if (-not (Test-Path -LiteralPath 'node_modules/.bin/tauri.cmd' -PathType Leaf)) {
            Invoke-BuildCommand 'npm.cmd' @('ci', '--include=dev')
        }
        $desktopTarget = Get-CargoTargetDirectory $desktopManifest
        Invoke-BuildCommand 'npm.cmd' @('run', 'build:tauri', '--', '--no-bundle', '--ci', '--', '--locked')
    } finally {
        Pop-Location
    }

    $executables = @(
        (Join-Path $cliTarget 'release/cassandra.exe')
        (Join-Path $desktopTarget 'release/cassandra-desktop.exe')
    )
    foreach ($executable in $executables) {
        if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) {
            throw "Build output was not found at $executable."
        }
    }

    New-Item -ItemType Directory -Path $binDirectory -Force | Out-Null
    foreach ($executable in $executables) {
        $destination = Join-Path $binDirectory (Split-Path -Leaf $executable)
        $staged = "$destination.$([Guid]::NewGuid().ToString('N')).tmp"
        try {
            [IO.File]::Copy($executable, $staged)
            if ([IO.File]::Exists($destination)) {
                [IO.File]::Replace($staged, $destination, [NullString]::Value)
            } else {
                [IO.File]::Move($staged, $destination)
            }
        } finally {
            if ([IO.File]::Exists($staged)) {
                Remove-Item -LiteralPath $staged -Force
            }
        }
        Write-Host "Built $destination"
    }
} finally {
    Pop-Location
}
