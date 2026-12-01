$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = Join-Path $root 'node_modules\electron\dist\electron.exe'
$args = "`"$(Join-Path $root 'pokeidle-hub\main.js')`""
$icon = Join-Path $root 'pokeidle-hub\assets\pokeidle.ico'

if (-not (Test-Path $target)) {
  throw "Electron nao encontrado em $target"
}

$ws = New-Object -ComObject WScript.Shell
$destinos = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'PokeIdle Hub.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'PokeIdle Hub.lnk')
)

foreach ($lnkPath in $destinos) {
  $sc = $ws.CreateShortcut($lnkPath)
  $sc.TargetPath = $target
  $sc.Arguments = $args
  $sc.WorkingDirectory = $root
  $sc.Description = 'PokeIdle Hub — Conta Principal, Radar e Tracker'
  if (Test-Path $icon) { $sc.IconLocation = "$icon,0" }
  $sc.Save()
  Write-Output "Criado: $lnkPath"
}
