# LANZADOR del ENSAYO REVERSIBLE de Puntos 30 dias en STAGING ca10112ba2. Ejecutarlo requiere autorizacion expresa de Michel.
#   Sesion 1 (solo lectura): marca de staging + foto previa.
#   Sesion 2: ensayo-seco.sql, UNA transaccion que termina en ROLLBACK.
#   Sesion 3 (solo lectura): foto posterior. Despues, veredicto del envoltorio.
# No repite ni repara nada. La contrasena la pide psql (-W) en cada sesion: este archivo no la lee, no la guarda y no la imprime.
# Codigos de salida: 0 EXITO | 2 detenido antes de conectar (archivos, herramientas, carpeta) | 4 destino rechazado | 5 FALLIDA |
#                    6 INCOMPLETA | 7 sin confirmacion | 8 bloqueado por otra ejecucion | 9 INTERRUMPIDA
$ErrorActionPreference = 'Stop'
$Esperada = 'ca10112ba2'
$DockerExe = 'docker'
$Raiz = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$BaseEvidencia = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..\evidencia-staging\puntos30d-ensayo'))
$ComunRuta = Join-Path $Raiz '..\mibe-saas-reintegracion-v5v8\pruebas-locales\base-temporal\STAGING-COMUN.ps1'
$HashComun = 'e03f1efa2390bc80a300768658f5159a63259f6fb54fc28a5866f21549854747'
$HashEnsayo = 'b0793c9e362d504ab18c3f374d31b2056229cf92cd84c2eaef046c607aaec204'
$Hashes = [ordered]@{
  'tests\puntos-30d\ensayo-seco\envoltorio.cjs'       = 'c0e61e55138b5aa17c79bd6da9f5b83bb359df8825f777e8510d33020c6e89a8'
  'tests\puntos-30d\ensayo-seco\ops-1-antes.sql'      = '81b26234fea3c313fca79a1a1dd8c87138ef5e00945c33e547c1d246959ac333'
  'tests\puntos-30d\ensayo-seco\ops-2-inerte.sql'     = '655f5d69f9196120aeacdfd05b3ccea52e16bfb20b1d215ec768ec63a265390f'
  'tests\puntos-30d\ensayo-seco\ops-3-operaciones.sql' = '942d073f5ab22f392204d90f4342085b7ff4d5b473ac9efba35ed48e80698344'
  'tests\puntos-30d\ensayo-seco\foto.sql'             = 'd531b73c4d2806c3e9e86e71177bb5ec41faf3dc3882802bf98d6de147a2b2e5'
  'PUNTOS_30D_INSTALAR.sql'                           = '86cb368452fd918c73e8d6aedda24c14b14dd98a3437e63732b84c271b3388e7'
  'PUNTOS_30D_REINICIO.sql'                           = '73668f602c77754d1d0fc537f7d9a1afe9f007c23adc9f3352c4cdd7f492910b'
}
$Frase = 'ENSAYAR PUNTOS EN STAGING ' + $Esperada
$Contenedor = 'lacava-ensayo-puntos-' + $Esperada
$Bloqueo = Join-Path $BaseEvidencia ('BLOQUEO-' + $Esperada + '.lock')
$Utf8 = New-Object System.Text.UTF8Encoding $false

function Get-Huella([string]$f) { return (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() }
function Stop-Antes([int]$codigo, [string]$mensaje) { Write-Host ''; Write-Host $mensaje -ForegroundColor Red; exit $codigo }

# ---------------------------------------------------------------- 1. integridad y herramientas (sin conectar)
if (-not (Test-Path -LiteralPath $ComunRuta) -or (Get-Huella $ComunRuta) -ne $HashComun) { Stop-Antes 2 'DETENIDO: STAGING-COMUN.ps1 falta o no coincide con su SHA-256. No se conecto.' }
foreach ($k in $Hashes.Keys) {
  $f = Join-Path $Raiz $k
  if (-not (Test-Path -LiteralPath $f) -or (Get-Huella $f) -ne $Hashes[$k]) { Stop-Antes 2 ('DETENIDO: ' + $k + ' falta o no coincide con su SHA-256. No se conecto.') }
}
. $ComunRuta
$Envoltorio = Join-Path $Raiz 'tests\puntos-30d\ensayo-seco\envoltorio.cjs'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-Antes 2 'DETENIDO: no se encontro node. No se conecto.' }
$p = Probar-Docker $DockerExe; if ($p) { Stop-Antes 2 ($p + ' No se conecto.') }
if (Buscar-Repositorio $BaseEvidencia) { Stop-Antes 2 'DETENIDO: la carpeta de evidencias quedaria dentro de un repositorio. No se conecto.' }

# ---------------------------------------------------------------- 2. destino y confirmacion (sin conectar)
Write-Host ('ENSAYO REVERSIBLE de Puntos 30 dias. Solo STAGING ' + $Esperada + '. Staging debe estar SIN USO mientras dura.') -ForegroundColor Yellow
Write-Host 'Datos de STAGING (Supabase > Connect > Session pooler). No se guardan.' -ForegroundColor Yellow
$h = ('' + (Read-Host 'Servidor (host) del Session pooler de STAGING')).Trim()
$u = ('' + (Read-Host 'Usuario (postgres.xxxxxxxxxxxxxxxxxxxx) de STAGING')).Trim()
$motivo = Probar-Destino $h $u 'postgres' '.pooler.supabase.com'
if ($motivo) { Stop-Antes 4 ($motivo + ' No se conecto.') }
if ((Huella-Proyecto $u) -ne $Esperada) { Stop-Antes 4 ('DETENIDO: la huella de ese proyecto no es ' + $Esperada + '. No se conecto.') }
$referencia = $u.Substring($u.IndexOf('.') + 1)
Write-Host ''
Write-Host 'Efectos: bloquea tablas mientras corre, instala y opera DENTRO de una transaccion que termina en ROLLBACK.'
Write-Host 'Las secuencias pueden avanzar y no se restauran. Se pide la contrasena 3 veces (3 sesiones).'
if (-not (Pedir-Confirmacion $Frase '')) { Stop-Antes 7 'La frase no coincide. No se conecto.' }

# ---------------------------------------------------------------- 3. bloqueo por destino
New-Item -ItemType Directory -Force -Path $BaseEvidencia | Out-Null
function Show-AyudaBloqueo {
  Write-Host 'Comprobar si el bloqueo es huerfano (no se borra solo):'
  Write-Host ('  1) Get-Content "' + $Bloqueo + '"        -> anota el pid')
  Write-Host '  2) Get-Process -Id <pid>                  -> no debe existir ese proceso'
  Write-Host ('  3) docker ps -a --filter name=' + $Contenedor + '   -> no debe haber contenedor; si lo hay y el proceso no existe: docker rm -f ' + $Contenedor)
  Write-Host ('  Solo si se cumplen 2 y 3:  Remove-Item "' + $Bloqueo + '"')
  Write-Host '  Y esperar al menos 60 segundos antes de otro intento: es el limite que cierra una transaccion abandonada.'
  Write-Host '  Un cierre brusco puede dejar la carpeta temporal %TEMP%\lacava-ensayo-* (servidor y usuario, no la contrasena): borrarla.'
  Write-Host '  La ejecucion cortada NO tiene resultado valido: el estado de staging queda sin verificar.'
}
$candado = $null
try { $candado = [IO.File]::Open($Bloqueo, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read) }
catch [IO.IOException] {
  Write-Host ''; Write-Host 'BLOQUEADO: hay otra ejecucion (o un bloqueo sin liberar) para este destino. No se conecto.' -ForegroundColor Red
  Show-AyudaBloqueo; exit 8
}
$marca = $Utf8.GetBytes('pid=' + $PID + "`r`ninicio=" + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz') + "`r`nequipo=" + $env:COMPUTERNAME + "`r`n")
$candado.Write($marca, 0, $marca.Length); $candado.Flush()

function Remove-Contenedor {
  $ErrorActionPreference = 'Continue'
  try { & $DockerExe rm -f $Contenedor 2>$null | Out-Null } catch { }
}
function Test-Contenedor {
  $ErrorActionPreference = 'Continue'
  $x = @(& $DockerExe ps -a --filter ('name=' + $Contenedor) --format '{{.Names}}' 2>$null)
  return ($LASTEXITCODE -ne 0 -or ($x -contains $Contenedor))
}

$trabajo = $null; $ev = $null; $estado = $null; $salidaFinal = 9
$codigos = [ordered]@{ 'foto-antes' = 'no ejecutada'; 'ensayo' = 'no ejecutada'; 'foto-despues' = 'no ejecutada' }
$motivos = @()
# Copia a la evidencia lo que dejo una sesion, sin servidor, usuario, proyecto ni direcciones.
function Save-Sesion([string]$nombre) {
  foreach ($ext in @('out', 'err')) {
    $origen = Join-Path $trabajo ($nombre + '.' + $ext)
    $destino = Join-Path $ev ($nombre + '.' + $ext + '.txt')
    if (-not (Test-Path -LiteralPath $origen) -or (Test-Path -LiteralPath $destino)) { continue }
    $t = [IO.File]::ReadAllText($origen, [Text.Encoding]::UTF8)
    foreach ($par in @(@($u, '<usuario>'), @($referencia, '<proyecto>'), @($h, '<servidor>'))) { $t = $t -replace [regex]::Escape($par[0]), $par[1] }
    if ($ext -eq 'err') { $t = $t -replace '\b\d{1,3}(\.\d{1,3}){3}\b', '<ip>' }
    [IO.File]::WriteAllText($destino, $t, $Utf8)
  }
}
function Invoke-Sesion([string]$nombre, [bool]$soloLectura) {
  $a = @('run', '--rm', '-it', '--name', $Contenedor)
  if ($soloLectura) { $a += @('-e', 'PGOPTIONS=-c default_transaction_read_only=on') }
  $a += @('-v', ($trabajo + ':/trabajo'), 'postgres:17', 'sh', '/trabajo/psql.sh', ('/trabajo/' + $nombre + '.err'),
    ('host=' + $h + ' port=5432 dbname=postgres user=' + $u + ' sslmode=require'), '-X', '-W', '-q', '-A', '-t', '-P', 'pager=off', '-v', 'ON_ERROR_STOP=1',
    '-o', ('/trabajo/' + $nombre + '.out'), '-f', ('/trabajo/' + $nombre + '.sql'))
  Write-Host ''; Write-Host ('Sesion ' + $nombre + ': escribe la contrasena de STAGING.') -ForegroundColor Cyan
  $codigos[$nombre] = 'interrumpida'
  $ErrorActionPreference = 'Continue'
  & $DockerExe @a            # sin tuberia ni captura: el aviso de contrasena (sin salto de linea) debe verse en la consola
  $codigos[$nombre] = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  Remove-Contenedor          # la conexion queda cerrada antes de seguir
  Save-Sesion $nombre
  $err = Join-Path $ev ($nombre + '.err.txt')
  if (Test-Path -LiteralPath $err) { Get-Content -LiteralPath $err -Encoding UTF8 | Where-Object { $_ -match 'ERROR|FATAL|FALLO|ENSAYO|CORTE|PRECHEQUEO' } | Select-Object -First 8 | ForEach-Object { Write-Host ('  ' + $_) -ForegroundColor Red } }
}

try {
  if (Test-Contenedor) {
    $estado = 'BLOQUEADO'; $salidaFinal = 8
    Write-Host ''; Write-Host ('BLOQUEADO: existe (o no se pudo descartar) el contenedor ' + $Contenedor + '. No se conecto.') -ForegroundColor Red
    Show-AyudaBloqueo
  } else {
    # ------------------------------------------------------------ 4. carpeta nueva de evidencia y generacion
    $ev = Join-Path $BaseEvidencia (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
    New-Item -ItemType Directory -Path $ev | Out-Null      # sin -Force: nunca sobre una evidencia anterior
    $generado = Join-Path $ev 'generado'
    $ErrorActionPreference = 'Continue'
    & node $Envoltorio --salida $generado | Out-Host
    $g = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    $sqlEnsayo = Join-Path $generado 'ensayo-seco.sql'
    $sqlFoto = Join-Path $generado 'foto.sql'
    if ($g -ne 0 -or (Get-Huella $sqlEnsayo) -ne $HashEnsayo -or (Get-Huella $sqlFoto) -ne $Hashes['tests\puntos-30d\ensayo-seco\foto.sql']) {
      $estado = 'DETENIDA'; $salidaFinal = 2; $motivos += 'los archivos generados no son los esperados; no se conecto'
    } else {
      $trabajo = Join-Path ([IO.Path]::GetTempPath()) ('lacava-ensayo-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $trabajo | Out-Null
      [IO.File]::WriteAllText((Join-Path $trabajo 'psql.sh'), "err=`"`$1`"; shift`nexec psql `"`$@`" 2>`"`$err`"`n", $Utf8)
      # La primera sesion comprueba la marca ANTES de fotografiar; el ensayo la vuelve a comprobar dentro de su transaccion.
      $foto = [IO.File]::ReadAllText($sqlFoto, [Text.Encoding]::UTF8)
      [IO.File]::WriteAllText((Join-Path $trabajo 'foto-antes.sql'), ("\set ON_ERROR_STOP on`n" + ($script:SqlMarcaStaging -replace "`r", '') + "`n" + $foto), $Utf8)
      Copy-Item -LiteralPath $sqlEnsayo -Destination (Join-Path $trabajo 'ensayo.sql')
      Copy-Item -LiteralPath $sqlFoto -Destination (Join-Path $trabajo 'foto-despues.sql')
      if ((Get-Huella (Join-Path $trabajo 'ensayo.sql')) -ne $HashEnsayo) { throw 'la copia del ensayo no coincide' }

      Invoke-Sesion 'foto-antes' $true
      $antes = Join-Path $ev 'foto-antes.out.txt'
      $revision = @()
      if ($codigos['foto-antes'] -eq 0) {
        $ErrorActionPreference = 'Continue'
        $revision = @(& node $Envoltorio --foto $antes)
        $fotoOk = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = 'Stop'
      } else { $fotoOk = $false; $revision = @('la sesion de la foto previa salio con codigo ' + $codigos['foto-antes']) }
      if (-not $fotoOk) {
        $estado = 'FALLIDA'; $salidaFinal = 5; $motivos += $revision; $motivos += 'sin foto previa valida el ensayo NO se ejecuto'
      } else {
        Invoke-Sesion 'ensayo' $false
        # Aunque el ensayo falle, la foto posterior (solo lectura) dice como quedo la base. No se repite ni se repara nada.
        Invoke-Sesion 'foto-despues' $true
        $ErrorActionPreference = 'Continue'
        $v = @(& node $Envoltorio --veredicto --codigo ('' + $codigos['ensayo']) --ensayo (Join-Path $ev 'ensayo.out.txt') --antes $antes --despues (Join-Path $ev 'foto-despues.out.txt'))
        $cv = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        $estado = if ($v.Count) { $v[0] } else { 'FALLIDA' }
        $motivos += @($v | Select-Object -Skip 1)
        $salidaFinal = if ($cv -eq 0 -and $estado -eq 'EXITO') { 0 } elseif ($cv -eq 4) { 6 } else { 5 }
        if ($codigos['foto-despues'] -ne 0) { $estado = 'FALLIDA'; $salidaFinal = 5; $motivos += ('la sesion de la foto posterior salio con codigo ' + $codigos['foto-despues'] + ': sin comparacion no hay exito') }
        if ($estado -ne 'EXITO' -and $salidaFinal -eq 0) { $salidaFinal = 5 }
      }
    }
  }
} catch {
  $estado = 'FALLIDA'; $salidaFinal = 5; $motivos += ('error del lanzador: ' + $_.Exception.Message)
} finally {
  # Tambien con Ctrl+C: cerrar la conexion activa (el servidor deshace la transaccion), conservar lo que haya y liberar el bloqueo.
  if ($estado -ne 'BLOQUEADO') { Remove-Contenedor }
  if (-not $estado) { $estado = 'INTERRUMPIDA'; $salidaFinal = 9; $motivos += 'interrumpida antes de terminar: el estado de staging NO esta verificado' }
  if ($ev -and (Test-Path -LiteralPath $ev)) {
    if ($trabajo) { foreach ($n in $codigos.Keys) { try { Save-Sesion $n } catch { } } }
    $texto = @('ENSAYO REVERSIBLE DE PUNTOS 30 DIAS (sin contrasenas, servidor, usuario ni proyecto)', ('fecha_local: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')),
      ('destino_huella: ' + $Esperada), ('estado: ' + $estado), ('codigo_salida_lanzador: ' + $salidaFinal),
      ('codigo_sesion_foto_antes: ' + $codigos['foto-antes']), ('codigo_sesion_ensayo: ' + $codigos['ensayo']), ('codigo_sesion_foto_despues: ' + $codigos['foto-despues']),
      ('lanzador_sha256: ' + (Get-Huella $PSCommandPath)), ('comun_sha256: ' + $HashComun), ('ensayo_sha256: ' + $HashEnsayo)) +
      @($Hashes.Keys | ForEach-Object { 'sha256 ' + $_ + ': ' + $Hashes[$_] }) + @('detalle:') + @($motivos | ForEach-Object { '  ' + $_ })
    [IO.File]::WriteAllLines((Join-Path $ev 'RESULTADO.txt'), [string[]]$texto, $Utf8)
  }
  if ($trabajo) { Remove-Item -LiteralPath $trabajo -Recurse -Force -ErrorAction SilentlyContinue }
  if ($candado) { $candado.Dispose(); Remove-Item -LiteralPath $Bloqueo -Force -ErrorAction SilentlyContinue }
  if ($estado -ne 'BLOQUEADO') {
    $color = if ($estado -eq 'EXITO') { 'Green' } else { 'Red' }
    Write-Host ''; Write-Host ('ESTADO: ' + $estado) -ForegroundColor $color
    foreach ($m in $motivos) { Write-Host ('  ' + $m) }
    if ($ev) { Write-Host ('Evidencia: ' + $ev) }
    Write-Host ('Codigo de salida del lanzador: ' + $salidaFinal)
  }
}
exit $salidaFinal
