<#
.SYNOPSIS
    Instala e inicia o monblockd como servico do Windows (SYSTEM) via WinSW (W2, ADR-0016 D1).
.DESCRIPTION
    Copia build\windows\ para %ProgramFiles%\monBlock, prepara %ProgramData%\monBlock com ACL so de
    SYSTEM e Administradores, guarda um backup do hosts e registra o servico. Idempotente: reinstala por cima.
    Ate o instalador Inno da F4, este e o caminho de instalacao (e o que o teste real da F3 usa).
#>
[CmdletBinding()]
param([string]$SourceDir = (Join-Path $PSScriptRoot '..\..\build\windows'))
$ErrorActionPreference = 'Stop'

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Execute como Administrador.' }

$SourceDir = (Resolve-Path $SourceDir).Path
foreach ($f in 'monblockd.exe', 'monblockd-service.exe', 'monblockd-service.xml', 'pipe-acl.ps1', 'pipe-server-check.ps1') {
  if (-not (Test-Path (Join-Path $SourceDir $f))) { throw "Falta $f em $SourceDir (rode scripts\build-daemon-sea.ps1)." }
}
$installDir = Join-Path $env:ProgramFiles 'monBlock'
$dataDir = Join-Path $env:ProgramData 'monBlock'
$winsw = Join-Path $installDir 'monblockd-service.exe'

# 1. Para o servico antigo, se houver, antes de sobrescrever o binario.
if (Get-Service monblockd -ErrorAction SilentlyContinue) {
  Write-Host 'Servico existente: parando e removendo para atualizar...'
  & $winsw stop | Out-Null
  & $winsw uninstall | Out-Null
  Start-Sleep -Seconds 2
}

# 2. Binarios e helpers. %ProgramFiles% herda ACL de admin: o usuario comum nao altera os .ps1 (W21 depende disso).
New-Item -ItemType Directory -Force $installDir | Out-Null
if ($SourceDir.TrimEnd('\') -ne $installDir.TrimEnd('\')) {
  Copy-Item (Join-Path $SourceDir '*') $installDir -Recurse -Force # pelo instalador Inno os arquivos ja estao no lugar
}

# 3a. Fase 4.2: DATA_DIR que ja existe com dono que nao e SYSTEM, Administradores nem um administrador
#     (pasta pre-criada por usuario comum, que poderia reescrever a DACL depois) vai para quarentena.
#     Junctions e hardlinks plantados dentro dela ficam la; o daemon novo comeca numa pasta limpa.
$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
if (Test-Path -LiteralPath $dataDir) {
  $owner = ([IO.DirectoryInfo]::new($dataDir)).GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value
  $admins = @('S-1-5-18', 'S-1-5-32-544') + @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction SilentlyContinue | ForEach-Object { $_.SID.Value })
  if ($admins -notcontains $owner) {
    $quarantine = "$dataDir.quarentena-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Write-Warning "DATA_DIR com dono inesperado ($owner): movido para $quarantine."
    Move-Item -LiteralPath $dataDir -Destination $quarantine # falha (handle aberto) aborta a instalacao: fail-closed
    & $icacls $quarantine /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)(F)' '*S-1-5-32-544:(OI)(CI)(F)' /T /C /Q | Out-Null
  }
}

# 3b. DATA_DIR so de SYSTEM e Administradores, dono BA, sem heranca (o daemon confere de novo no boot, W20).
New-Item -ItemType Directory -Force $dataDir, (Join-Path $dataDir 'db'), (Join-Path $dataDir 'run'), (Join-Path $dataDir 'logs') | Out-Null
& $icacls $dataDir /setowner '*S-1-5-32-544' /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls /setowner do DATA_DIR falhou' }
& $icacls $dataDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)(F)' '*S-1-5-32-544:(OI)(CI)(F)' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls do DATA_DIR falhou' }

# 4. Backup do hosts original (uma vez), com hash. Fase 5.5: nunca com o bloco do monBlock (DATA_DIR
#    recriado com o bloco ainda no hosts); a desinstalacao tira so o bloco e usa o backup como ultimo recurso.
$hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$backup = Join-Path $dataDir 'hosts.install.bak'
if (-not (Test-Path $backup)) {
  $hostsText = [IO.File]::ReadAllText($hosts)
  if ($hostsText.Contains('# >>> MONBLOCK START >>>')) {
    $clean = [regex]::Replace($hostsText, '(?s)# >>> MONBLOCK START >>>.*?# <<< MONBLOCK END <<<\r?\n?', '').TrimEnd()
    [IO.File]::WriteAllText($backup, $(if ($clean) { "$clean`r`n" } else { '' }))
  } else {
    Copy-Item $hosts $backup
  }
  (Get-FileHash $backup -Algorithm SHA256).Hash | Set-Content -Encoding ascii "$backup.sha256"
}

# 5. Registra e inicia.
& $winsw install
if ($LASTEXITCODE -ne 0) { throw 'WinSW install falhou' }
& $winsw start
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline -and (Get-Service monblockd).Status -ne 'Running') { Start-Sleep -Milliseconds 500 }
if ((Get-Service monblockd).Status -ne 'Running') { throw 'O servico nao ficou Running em 30 s (ver %ProgramData%\monBlock\logs).' }

$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline -and -not ([IO.Directory]::GetFiles('\\.\pipe\') -contains '\\.\pipe\monblockd')) { Start-Sleep -Milliseconds 500 }
$pipe = [IO.Directory]::GetFiles('\\.\pipe\') -contains '\\.\pipe\monblockd'
Write-Host "monblockd instalado: servico Running, pipe $(if ($pipe) { 'aberto' } else { 'AUSENTE' })."

# 6. Vigilia do app (W19): a Camada 3 roda no app, entao ele precisa estar aberto. A tarefa abre o app
#    no logon de qualquer usuario e o relanca a cada 5 min se tiver sido fechado (instancia unica: um
#    app ja aberto ignora o --hidden). Disparada agora, tambem reabre o app depois de um upgrade.
$appExe = Join-Path $installDir 'app\monBlock.exe'
if (Test-Path $appExe) {
  $users = ([Security.Principal.SecurityIdentifier]'S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value
  $action = New-ScheduledTaskAction -Execute $appExe -Argument '--hidden'
  $atLogon = New-ScheduledTaskTrigger -AtLogOn
  $every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $principal = New-ScheduledTaskPrincipal -GroupId $users -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Hidden
  Register-ScheduledTask -TaskPath '\monBlock\' -TaskName 'App' -Action $action -Trigger $atLogon, $every5 -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskPath '\monBlock\' -TaskName 'App'
  Write-Host 'tarefa de vigilia do app registrada e disparada.'
}
