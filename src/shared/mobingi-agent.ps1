# mobingi-agent.ps1 - the AI agents' CLI for the mobingi overlays and the mobingi-addon host (agent.js next to this
# file is the other end). It finds the running apps' endpoints (%APPDATA%\mobingi-agent\endpoints\*.json: port + token,
# written by each running app), posts one JSON request to 127.0.0.1 and prints the answer. All the words come from the
# app; this file is ASCII only (Windows PowerShell 5.1 reads scripts in the system code page).
#
#   mobingi-agent apps                              running apps (and the host's add-ons)
#   mobingi-agent capabilities [<app>]              every command as JSON
#   mobingi-agent commands <app>                    one line per command
#   mobingi-agent doc <app> <command>               arguments, output, notes of one command
#   mobingi-agent <app> <command> [args] [--name value]
# options: --json (one JSON object) --by <agent name> --yes (a requiresConfirm command, after asking the user)
#          --dev (developer copies instead of the installed ones). A value @stdin is read from standard input (secrets).
# exit codes: 0 done, 2 cannot (nothing changed), 3 cancelled, 4 unknown app/command, 5 not delivered (not running, a
# person has to do something first, contract mismatch)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
try { [Console]::OutputEncoding = $utf8 } catch { }
$OutputEncoding = $utf8
$CONTRACT = 1

$json = $false; $by = $null; $yes = $false; $dev = $false
$rest = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $args.Count; $i++) {
  $a = [string]$args[$i]
  if ($a -eq '--json') { $json = $true }
  elseif ($a -eq '--yes') { $yes = $true }
  elseif ($a -eq '--dev') { $dev = $true }
  elseif ($a -eq '--by') { $i++; if ($i -lt $args.Count) { $by = [string]$args[$i] } }
  else { [void]$rest.Add($a) }
}

function Out-Answer($obj, $raw) {
  if ($json) { [Console]::Out.WriteLine($raw) } elseif ($obj.text) { [Console]::Out.WriteLine([string]$obj.text) }
}
function Fail($exit, $code, $message) {
  $o = [ordered]@{ contract = $CONTRACT; exit = $exit; error = $code; message = $message }
  $raw = ($o | ConvertTo-Json -Compress)
  if ($json) { [Console]::Out.WriteLine($raw) } else { [Console]::Error.WriteLine("${code}: $message") }
  exit $exit
}

if ($rest.Count -eq 0 -or $rest[0] -eq 'help' -or $rest[0] -eq '--help' -or $rest[0] -eq '-h') {
  [Console]::Out.WriteLine('mobingi-agent apps | capabilities [<app>] | commands <app> | doc <app> <command> | <app> <command> [args] [--name value]')
  [Console]::Out.WriteLine('options: --json --by <agent name> --yes --dev ; a value @stdin is read from standard input')
  [Console]::Out.WriteLine('start here: mobingi-agent apps, then mobingi-agent commands <app>')
  exit 0
}

$root = $env:MOBINGI_AGENT_DIR
if (-not $root) { $root = Join-Path $env:APPDATA 'mobingi-agent' }
$epDir = Join-Path $root 'endpoints'

function Get-Endpoints {
  $list = @()
  if (-not (Test-Path -LiteralPath $epDir)) { return $list }
  foreach ($f in Get-ChildItem -LiteralPath $epDir -Filter '*.json' -ErrorAction SilentlyContinue) {
    try {
      $ep = [System.IO.File]::ReadAllText($f.FullName, $utf8) | ConvertFrom-Json
    } catch { continue }
    if ($dev) { if ($ep.install -ne 'dev') { continue } } elseif ($ep.install -eq 'dev') { continue }
    if (-not (Get-Process -Id ([int]$ep.pid) -ErrorAction SilentlyContinue)) { continue }
    $list += $ep
  }
  return $list
}

function Send-Request($ep, $body) {
  $body['contract'] = $CONTRACT
  if ($by) { $body['by'] = $by }
  $text = ($body | ConvertTo-Json -Depth 6 -Compress)
  # (HttpWebRequest, not WebClient: an install or update can take minutes - WebClient gives up after 100 s)
  $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$($ep.port)/v1")
  $req.Method = 'POST'
  $req.ContentType = 'application/json; charset=utf-8'
  $req.Headers.Add('Authorization', 'Bearer ' + $ep.token)
  $req.Headers.Add('X-Mobingi-Agent', '1')
  $req.Timeout = 900000
  $req.ReadWriteTimeout = 900000
  $req.Proxy = $null
  $bytes = $utf8.GetBytes($text)
  $req.ContentLength = $bytes.Length
  try {
    $st = $req.GetRequestStream(); $st.Write($bytes, 0, $bytes.Length); $st.Close()
    $resp = $req.GetResponse()
  } catch [System.Net.WebException] {
    $resp = $_.Exception.Response
    if (-not $resp) { return $null }
  }
  $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), $utf8)
  $raw = $sr.ReadToEnd()
  $resp.Close()
  return @{ raw = $raw; obj = ($raw | ConvertFrom-Json) }
}

$eps = @(Get-Endpoints)
if ($eps.Count -eq 0) {
  $which = 'installed'
  if ($dev) { $which = 'developer' }
  Fail 5 'not_running' "no running $which mobingi app with an agent window (start the app or mobingi-addon first)"
}

# app id or name -> the endpoint that serves it (a running channel first)
function Find-App($id) {
  $best = $null
  foreach ($ep in $eps) {
    $r = Send-Request $ep @{ op = 'apps' }
    if (-not $r) { continue }
    foreach ($a in $r.obj.result) {
      $hit = ($a.app -eq $id) -or ($a.name -eq $id) -or ($id -eq 'host' -and $a.kind -eq 'host')
      if (-not $hit) { continue }
      $cand = @{ ep = $ep; app = $a.app; running = [bool]$a.running }
      if ($cand.running) { return $cand }
      if (-not $best) { $best = $cand }
    }
  }
  return $best
}

$verb = $rest[0]
if ($verb -eq 'apps') {
  $all = @(); $lines = @()
  foreach ($ep in $eps) {
    $r = Send-Request $ep @{ op = 'apps' }
    if (-not $r) { continue }
    $all += $r.obj.result
    $lines += [string]$r.obj.text
  }
  if ($json) { [Console]::Out.WriteLine((@{ contract = $CONTRACT; exit = 0; result = $all } | ConvertTo-Json -Depth 6 -Compress)) }
  else { [Console]::Out.WriteLine(($lines -join "`n")) }
  exit 0
}

if ($verb -eq 'capabilities' -and $rest.Count -lt 2) {
  $caps = @()
  foreach ($ep in $eps) {
    $r = Send-Request $ep @{ op = 'apps' }
    if (-not $r) { continue }
    foreach ($a in $r.obj.result) {
      if (-not $a.running) { continue }
      $c = Send-Request $ep @{ op = 'capabilities'; app = $a.app }
      if ($c -and $c.obj.exit -eq 0) { $caps += $c.obj.result }
    }
  }
  [Console]::Out.WriteLine((@{ contract = $CONTRACT; exit = 0; result = $caps } | ConvertTo-Json -Depth 8 -Compress))
  exit 0
}

if ($verb -eq 'capabilities' -or $verb -eq 'commands' -or $verb -eq 'doc') {
  if ($rest.Count -lt 2) { Fail 2 'bad_args' "usage: mobingi-agent $verb <app>" }
  $t = Find-App $rest[1]
  if (-not $t) { Fail 4 'unknown_app' ('no running app called ' + $rest[1]) }
  $body = @{ op = $verb; app = $t.app }
  if ($verb -eq 'doc') {
    if ($rest.Count -lt 3) { Fail 2 'bad_args' 'usage: mobingi-agent doc <app> <command>' }
    $body['command'] = $rest[2]
  }
  $r = Send-Request $t.ep $body
  if (-not $r) { Fail 5 'not_running' 'the app did not answer' }
  if ($verb -eq 'capabilities') { [Console]::Out.WriteLine($r.raw) } else { Out-Answer $r.obj $r.raw }
  exit ([int]$r.obj.exit)
}

# <app> <command> [args]
if ($rest.Count -lt 2) { Fail 2 'bad_args' "usage: mobingi-agent $verb <command> [args] (mobingi-agent commands $verb)" }
$t = Find-App $verb
if (-not $t) { Fail 4 'unknown_app' ("no running app called $verb (mobingi-agent apps)") }
$pos = New-Object System.Collections.ArrayList
$named = @{}
for ($i = 2; $i -lt $rest.Count; $i++) {
  $a = $rest[$i]
  if ($a.StartsWith('--') -and $a.Length -gt 2) {
    $k = $a.Substring(2)
    if ($i + 1 -lt $rest.Count -and -not $rest[$i + 1].StartsWith('--')) {
      $i++
      $v = $rest[$i]
      if ($v -eq '@stdin') { $v = [Console]::In.ReadLine() }
      $named[$k] = $v
    } else { $named[$k] = $true }
  } else {
    if ($a -eq '@stdin') { $a = [Console]::In.ReadLine() }
    [void]$pos.Add($a)
  }
}
$r = Send-Request $t.ep @{ op = 'call'; app = $t.app; command = $rest[1]; pos = @($pos); named = $named; yes = $yes }
if (-not $r) { Fail 5 'not_running' 'the app did not answer' }
if (-not $json -and [int]$r.obj.exit -ne 0) {
  [Console]::Out.WriteLine([string]$r.obj.text)
  if ($r.obj.would) { [Console]::Out.WriteLine('would: ' + [string]$r.obj.would) }
  if ($r.obj.hint) { [Console]::Out.WriteLine('hint: ' + [string]$r.obj.hint) }
} else { Out-Answer $r.obj $r.raw }
exit ([int]$r.obj.exit)
