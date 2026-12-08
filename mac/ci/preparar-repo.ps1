# Copia la version Mac al repo local de GitHub (C:\Users\oscar\ZahidStudio-publicar) para que
# el workflow arme el .dmg. NO hace commit ni push: eso se hace a mano despues de revisar.
#   powershell -ExecutionPolicy Bypass -File ci\preparar-repo.ps1
param([string]$Repo = 'C:\Users\oscar\ZahidStudio-publicar')
$ErrorActionPreference = 'Stop'
$Mac = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $Repo '.git'))) { throw "No encuentro el repo en $Repo" }

$dst = Join-Path $Repo 'mac'
Remove-Item -LiteralPath $dst -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $dst | Out-Null
foreach ($item in '.gitignore', 'package.json', 'publicacion-mac.json', 'README.md', 'shell', 'core', 'scripts', 'test', 'ci') {
  Copy-Item -LiteralPath (Join-Path $Mac $item) -Destination $dst -Recurse -Force
}
$wf = Join-Path $Repo '.github\workflows'
New-Item -ItemType Directory -Force $wf | Out-Null
Copy-Item -LiteralPath (Join-Path $Mac 'ci\mac-dmg.yml') -Destination (Join-Path $wf 'mac-dmg.yml') -Force
"Listo. Revisa con:  git -C `"$Repo`" status"
"Despues: git add mac .github ; git commit -m `"Version Mac`" ; git push   (y en GitHub: Actions > Run workflow)"
