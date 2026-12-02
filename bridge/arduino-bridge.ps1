<#
.SYNOPSIS
  Puente Serial Plug & Play Arduino -> Supabase (sin dependencias externas en Windows).
  - Auto-detecta el puerto COM de tu Arduino (UNO, Nano, Mega, CH340, CP210x, FTDI).
  - Filtra ruido de arranque DTR y exige tramas completas C1..C4.
  - Se reconecta automáticamente si el cable USB se desconecta brevemente.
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

function Find-ArduinoPort {
  $rawPorts = [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique
  if ($rawPorts.Count -eq 0) { return $null }

  $candidates = @()
  try {
    $pnp = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '\(COM\d+\)' }
    foreach ($dev in $pnp) {
      if ($dev.Name -match '\((COM\d+)\)') {
        $com = $Matches[1]
        if ($rawPorts -contains $com) {
          $isUsbArduino = ($dev.Name -match 'Arduino|CH340|CH341|CP210|FTDI|USB|Serial|Dispositivo serie')
          $candidates += [PSCustomObject]@{
            Port        = $com
            Description = $dev.Name
            Score       = if ($isUsbArduino) { 2 } else { 1 }
          }
        }
      }
    }
  } catch {}

  if ($candidates.Count -eq 0) {
    foreach ($p in $rawPorts) {
      $candidates += [PSCustomObject]@{ Port = $p; Description = $p; Score = 1 }
    }
  }

  $preferred = @($candidates | Where-Object { $_.Score -eq 2 } | Sort-Object Port)
  if ($preferred.Count -eq 1) {
    Write-Host "Arduino detectado automáticamente: $($preferred[0].Description)" -ForegroundColor Green
    return $preferred[0].Port
  }

  if ($candidates.Count -eq 1) {
    Write-Host "Puerto detectado: $($candidates[0].Description)" -ForegroundColor Green
    return $candidates[0].Port
  }

  Write-Host "`nPuertos disponibles en esta PC:" -ForegroundColor Cyan
  for ($i = 0; $i -lt $candidates.Count; $i++) {
    Write-Host "  [$($i + 1)] $($candidates[$i].Port) - $($candidates[$i].Description)"
  }
  $choice = Read-Host "Elige el número del puerto de tu Arduino (Enter = 1)"
  if ([string]::IsNullOrWhiteSpace($choice)) { return $candidates[0].Port }
  $idx = [int]$choice - 1
  if ($idx -ge 0 -and $idx -lt $candidates.Count) {
    return $candidates[$idx].Port
  }
  return $candidates[0].Port
}

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  SmartPark IoT - Puente Arduino Plug & Play" -ForegroundColor Cyan
Write-Host "=====================================================" -ForegroundColor Cyan

$selectedPort = $PortName
if ([string]::IsNullOrWhiteSpace($selectedPort)) {
  while ([string]::IsNullOrWhiteSpace($selectedPort)) {
    $selectedPort = Find-ArduinoPort
    if ([string]::IsNullOrWhiteSpace($selectedPort)) {
      Write-Host "Esperando a que conectes el Arduino por USB..." -ForegroundColor Yellow
      Start-Sleep -Seconds 2
    }
  }
}

while ($true) {
  $serial = New-Object System.IO.Ports.SerialPort $selectedPort, $BaudRate, ([System.IO.Ports.Parity]::None), 8, ([System.IO.Ports.StopBits]::One)
  $serial.ReadTimeout = 1000
  $serial.NewLine = "`n"

  try {
    $serial.Open()
    $connectedAt = [DateTime]::UtcNow
    Write-Host "Conectado a $selectedPort ($BaudRate baudios). Estabilizando sensores (1.5s)..." -ForegroundColor Green

    $lastStates = @{}
    $lastCycleSync = [DateTime]::UtcNow
    $lastFrameKey = ""
    $stableCount = 0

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

      if ($line -and (([DateTime]::UtcNow - $connectedAt).TotalMilliseconds -ge 1500)) {
        $matches = [regex]::Matches($line, "C([1-4])\s*:\s*(OCUPADO|LIBRE|1|0)")
        if ($matches.Count -eq 4) {
          $parsedMap = @{}
          foreach ($m in $matches) {
            $id = [int]$m.Groups[1].Value
            $tok = $m.Groups[2].Value
            $parsedMap[$id] = ($tok -eq "OCUPADO" -or $tok -eq "1")
          }
          $frameKey = "$($parsedMap[1])|$($parsedMap[2])|$($parsedMap[3])|$($parsedMap[4])"
          if ($frameKey -eq $lastFrameKey) {
            $stableCount++
          } else {
            $lastFrameKey = $frameKey
            $stableCount = 1
          }

          if ($stableCount -ge 2) {
            $nowIso = [DateTime]::UtcNow.ToString("o")

            foreach ($spotId in 1..4) {
              $isOccupied = [bool]$parsedMap[$spotId]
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
      }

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
  catch {
    Write-Host "Conexión interrumpida ($($_.Exception.Message)). Reintentando en 3 segundos..." -ForegroundColor Yellow
  }
  finally {
    if ($serial.IsOpen) { $serial.Close() }
  }
  Start-Sleep -Seconds 3
}
