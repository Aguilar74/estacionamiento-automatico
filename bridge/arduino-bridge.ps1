<#
.SYNOPSIS
  Puente Serial Arduino -> Supabase (sin dependencias externas en Windows).
  Lee la salida original del Arduino (9600 baudios):
    C1: OCUPADO | C2: LIBRE | C3: LIBRE | C4: LIBRE
  Actualiza en tiempo real Supabase y dispara alertas si un auto sale sin pagar.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\bridge\arduino-bridge.ps1 -PortName COM3
#>
param(
  [string]$PortName = "",
  [int]$BaudRate = 9600,
  [string]$SupabaseUrl = "https://qidwrxlfovuchxgzcdln.supabase.co",
  [string]$SupabaseKey = "sb_publishable_8z6Zj-VJTcTKjDdZzs1baQ_mLoApdBO"
)

$ErrorActionPreference = "Stop"

$Headers = @{
  "apikey"        = $SupabaseKey
  "Authorization" = "Bearer $SupabaseKey"
  "Content-Type"  = "application/json"
  "Prefer"        = "return=representation"
}

function Invoke-Sb {
  param(
    [string]$Method,
    [string]$Path,
    [object]$Body = $null
  )
  $uri = "$SupabaseUrl/rest/v1/$Path"
  if ($null -ne $Body) {
    $json = $Body | ConvertTo-Json -Depth 6 -Compress
    return Invoke-RestMethod -Method $Method -Uri $uri -Headers $Headers -Body ([System.Text.Encoding]::UTF8.GetBytes($json))
  }
  return Invoke-RestMethod -Method $Method -Uri $uri -Headers $Headers
}

function Get-FeeAmount {
  param([int]$Seconds, [double]$Rate, [string]$Mode)
  if ($Seconds -le 0) { return 0.0 }
  switch ($Mode) {
    "hora_iniciada" {
      $hrs = [Math]::Max(1, [Math]::Ceiling($Seconds / 3600.0))
      return [Math]::Round($hrs * $Rate, 2)
    }
    "demo_acelerado" {
      return [Math]::Round(($Seconds / 60.0) * $Rate, 2)
    }
    default {
      return [Math]::Round(($Seconds / 3600.0) * $Rate, 2)
    }
  }
}

$ports = [System.IO.Ports.SerialPort]::GetPortNames()
if ([string]::IsNullOrWhiteSpace($PortName)) {
  if ($ports.Count -eq 0) {
    Write-Host "No se detectaron puertos COM activos. Conecta el Arduino por USB e intenta de nuevo." -ForegroundColor Red
    exit 1
  }
  Write-Host ("Puertos COM disponibles: " + ($ports -join ", ")) -ForegroundColor Cyan
  $PortName = $ports[0]
  Write-Host "Usando puerto automático: $PortName" -ForegroundColor Yellow
}

$serial = New-Object System.IO.Ports.SerialPort $PortName, $BaudRate, ([System.IO.Ports.Parity]::None), 8, ([System.IO.Ports.StopBits]::One)
$serial.ReadTimeout = 1000
$serial.NewLine = "`n"

try {
  $serial.Open()
  Write-Host "Conectado a $PortName a $BaudRate baudios. Sincronizando con Supabase..." -ForegroundColor Green

  $lastStates = @{}
  $lastCycleSync = [DateTime]::UtcNow

  # Cargar estado inicial de Supabase
  $cfgList = Invoke-Sb -Method "GET" -Path "parking_config?id=eq.1"
  $cfg = if ($cfgList -and $cfgList.Count -gt 0) { $cfgList[0] } else { @{ tarifa_hora = 50; modo_cobro = "proporcional" } }
  $spotsInit = Invoke-Sb -Method "GET" -Path "parking_spots?order=id.asc"
  foreach ($sp in $spotsInit) {
    $lastStates[[int]$sp.id] = [bool]$sp.ocupado
  }

  while ($true) {
    try {
      $line = $serial.ReadLine().Trim().ToUpper()
    } catch [System.TimeoutException] {
      $line = ""
    }

    if ($line) {
      $matches = [regex]::Matches($line, "C([1-4])\s*:\s*(OCUPADO|LIBRE|1|0)")
      if ($matches.Count -gt 0) {
        $nowIso = [DateTime]::UtcNow.ToString("o")

        foreach ($m in $matches) {
          $spotId = [int]$m.Groups[1].Value
          $token = $m.Groups[2].Value
          $isOccupied = ($token -eq "OCUPADO" -or $token -eq "1")

          if (-not $lastStates.ContainsKey($spotId) -or $lastStates[$spotId] -ne $isOccupied) {
            $lastStates[$spotId] = $isOccupied
            $spotArr = Invoke-Sb -Method "GET" -Path "parking_spots?id=eq.$spotId"
            if (-not $spotArr -or $spotArr.Count -eq 0) { continue }
            $spot = $spotArr[0]
            if ([bool]$spot.ocupado -eq $isOccupied) { continue }

            $cfgList = Invoke-Sb -Method "GET" -Path "parking_config?id=eq.1"
            if ($cfgList -and $cfgList.Count -gt 0) { $cfg = $cfgList[0] }
            $rate = [double]$cfg.tarifa_hora
            $mode = [string]$cfg.modo_cobro

            if ($isOccupied) {
              $sessId = [guid]::NewGuid().ToString()
              $folio = "SP-C$spotId-" + (Get-Date -Format "HHmmss") + "-" + (Get-Random -Minimum 100 -Maximum 999)
              $newSess = @{
                id               = $sessId
                folio            = $folio
                cajon_id         = $spotId
                estado           = "activo"
                hora_entrada     = $nowIso
                tiempo_segundos  = 0
                tarifa_hora      = $rate
                modo_cobro       = $mode
                monto_calculado  = 0
                monto_pagado     = 0
                pagado           = $false
                placa_referencia = ""
                origen_sensor    = "arduino_bridge_ps"
                created_at       = $nowIso
                updated_at       = $nowIso
              }
              Invoke-Sb -Method "POST" -Path "parking_sessions" -Body $newSess | Out-Null
              Invoke-Sb -Method "PATCH" -Path "parking_spots?id=eq.$spotId" -Body @{
                ocupado              = $true
                sesion_actual_id     = $sessId
                ultimo_cambio        = $nowIso
                ultimo_pulso         = $nowIso
                origen_actualizacion = "arduino_bridge_ps"
              } | Out-Null
              Write-Host "[$nowIso] ENTRADA -> Cajón $spotId ($folio)" -ForegroundColor Cyan
            }
            else {
              $sess = $null
              if ($spot.sesion_actual_id) {
                $sList = Invoke-Sb -Method "GET" -Path "parking_sessions?id=eq.$($spot.sesion_actual_id)"
                if ($sList -and $sList.Count -gt 0) { $sess = $sList[0] }
              }
              if ($null -eq $sess) {
                Invoke-Sb -Method "PATCH" -Path "parking_spots?id=eq.$spotId" -Body @{
                  ocupado              = $false
                  sesion_actual_id     = $null
                  ultimo_cambio        = $nowIso
                  ultimo_pulso         = $nowIso
                  origen_actualizacion = "arduino_bridge_ps"
                } | Out-Null
                continue
              }

              $entryDt = [DateTime]::Parse($sess.hora_entrada).ToUniversalTime()
              $secs = [Math]::Max(0, [int][Math]::Floor(([DateTime]::UtcNow - $entryDt).TotalSeconds))

              if ([bool]$sess.pagado) {
                $dur = if ([int]$sess.tiempo_segundos -gt 0) { [int]$sess.tiempo_segundos } else { $secs }
                Invoke-Sb -Method "PATCH" -Path "parking_sessions?id=eq.$($sess.id)&estado=in.(activo,pagado_en_cajon)" -Body @{
                  estado          = "completado"
                  hora_salida     = $nowIso
                  tiempo_segundos = $dur
                  updated_at      = $nowIso
                } | Out-Null
                Invoke-Sb -Method "PATCH" -Path "parking_spots?id=eq.$spotId" -Body @{
                  ocupado              = $false
                  sesion_actual_id     = $null
                  ultimo_cambio        = $nowIso
                  ultimo_pulso         = $nowIso
                  origen_actualizacion = "arduino_bridge_ps"
                } | Out-Null
                Write-Host "[$nowIso] SALIDA PAGADA -> Cajón $spotId" -ForegroundColor Green
              }
              else {
                $debt = Get-FeeAmount -Seconds $secs -Rate ([double]$sess.tarifa_hora) -Mode ([string]$sess.modo_cobro)
                $updated = Invoke-Sb -Method "PATCH" -Path "parking_sessions?id=eq.$($sess.id)&estado=in.(activo,pagado_en_cajon)" -Body @{
                  estado          = "sin_pagar"
                  hora_salida     = $nowIso
                  tiempo_segundos = $secs
                  monto_calculado = $debt
                  updated_at      = $nowIso
                }
                Invoke-Sb -Method "PATCH" -Path "parking_spots?id=eq.$spotId" -Body @{
                  ocupado              = $false
                  sesion_actual_id     = $null
                  ultimo_cambio        = $nowIso
                  ultimo_pulso         = $nowIso
                  origen_actualizacion = "arduino_bridge_ps"
                } | Out-Null

                if ($updated -and $updated.Count -gt 0) {
                  $alertBody = @{
                    id              = [guid]::NewGuid().ToString()
                    session_id      = $sess.id
                    cajon_id        = $spotId
                    tipo            = "salida_sin_pago"
                    titulo          = "¡ALERTA! Vehículo salió del Cajón $spotId sin pagar"
                    mensaje         = "Sensor volvió a LIBRE (0) sin pago. Estancia: ${secs}s | Adeudo: `$$debt MXN."
                    hora_entrada    = $sess.hora_entrada
                    hora_salida     = $nowIso
                    tiempo_segundos = $secs
                    monto_adeudado  = $debt
                    atendida        = $false
                    created_at      = $nowIso
                  }
                  Invoke-Sb -Method "POST" -Path "parking_alerts" -Body $alertBody | Out-Null
                  Write-Host "[$nowIso] ¡ALERTA EVASIÓN! Cajón $spotId salió SIN PAGAR (`$$debt MXN)" -ForegroundColor Red
                }
              }
            }
          }
        }
      }
    }

    # Ciclo cada 3 segundos para actualizar tiempo y monto de sesiones activas en Supabase
    if (([DateTime]::UtcNow - $lastCycleSync).TotalSeconds -ge 3) {
      $lastCycleSync = [DateTime]::UtcNow
      $nowIso = [DateTime]::UtcNow.ToString("o")
      $activeList = Invoke-Sb -Method "GET" -Path "parking_sessions?estado=eq.activo&pagado=eq.false"
      foreach ($act in $activeList) {
        $entryDt = [DateTime]::Parse($act.hora_entrada).ToUniversalTime()
        $secs = [Math]::Max(0, [int][Math]::Floor(([DateTime]::UtcNow - $entryDt).TotalSeconds))
        $amt = Get-FeeAmount -Seconds $secs -Rate ([double]$act.tarifa_hora) -Mode ([string]$act.modo_cobro)
        Invoke-Sb -Method "PATCH" -Path "parking_sessions?id=eq.$($act.id)&estado=eq.activo" -Body @{
          tiempo_segundos = $secs
          monto_calculado = $amt
          updated_at      = $nowIso
        } | Out-Null
      }
    }
  }
}
finally {
  if ($serial.IsOpen) { $serial.Close() }
  Write-Host "Puerto serial cerrado."
}
