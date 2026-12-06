// findcli.js - where MabinogiMobile_CLI.exe is. The same file in 극악무도한 자동화 · 숙제도우미 · 무게추 (user 12-06: a game
// installed somewhere other than Program Files (x86)\MabinogiMobile on C: - F: left another PC with "CLI 없음").
// Looked for in this order - a folder counts only if the exe is in it:
//   1. MOBINGI_CLI
//   2. the game's install folder in the registry: Uninstall\MabinogiM's InstallLocation (HKLM WOW6432Node, HKLM, HKCU),
//      then any Uninstall entry whose DisplayName is 마비노기 모바일 / Mabinogi Mobile (the key's name may change)
//   3. the folder of a running MabinogiMobile.exe
//   4. Program Files (x86)\MabinogiMobile on C: - F:
//   5. PATH (the bare name - a missing one fails to start: 'noexe')
// 2 and 3 are one hidden PowerShell read (reads only), asked off the main thread; it failing is the same as finding
// nothing there. A path found is kept until it is gone; a search that found nothing is not run again within 30 s,
// and searched() says where it looked (paths only) for the log line of a 'noexe'.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const EXE = 'MabinogiMobile_CLI.exe';
const DEFAULT_EXES = 'CDEF'.split('').map((d) => `${d}:\\Program Files (x86)\\MabinogiMobile\\${EXE}`);
const RETRY = 30 * 1000;      // (the widget's src/game.py waits as long)
const UNINSTALL = '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const ROOTS = ['HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', `HKLM:${UNINSTALL}`, `HKCU:${UNINSTALL}`];

// -> JSON { named: [folder], listed: [folder], processes: [exe path] } on stdout (UTF-8)
const SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$named = @(); $listed = @()',
  `foreach ($root in @(${ROOTS.map((r) => `'${r}'`).join(', ')})) {`,
  '  foreach ($key in @(Get-ChildItem -LiteralPath $root)) {',
  '    $p = Get-ItemProperty -LiteralPath $key.PSPath',
  '    $loc = [string]$p.InstallLocation',
  '    if (-not $loc) { continue }',
  "    if ($key.PSChildName -eq 'MabinogiM') { $named += $loc }",
  "    elseif ([string]$p.DisplayName -match 'Mabinogi ?Mobile|\uB9C8\uBE44\uB178\uAE30 ?\uBAA8\uBC14\uC77C') { $listed += $loc }",
  '  }',
  '}',
  // a running game's path - QueryFullProcessImageName with PROCESS_QUERY_LIMITED_INFORMATION reads one run as admin too
  // (Get-Process's .Path does not); compiled only when the game is running
  '$processes = @()',
  '$running = @(Get-Process -Name MabinogiMobile)',
  'if ($running.Count) {',
  "  Add-Type -Namespace MobingiFind -Name Native -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern IntPtr OpenProcess(int access, bool inherit, int id); [DllImport(\"kernel32.dll\", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, System.Text.StringBuilder name, ref int size); [DllImport(\"kernel32.dll\")] public static extern bool CloseHandle(IntPtr handle);'",
  '  foreach ($game in $running) {',
  '    $h = [MobingiFind.Native]::OpenProcess(0x1000, $false, $game.Id)',
  '    if ($h -eq [IntPtr]::Zero) { continue }',
  '    $name = New-Object System.Text.StringBuilder 1024; $size = 1024',
  '    if ([MobingiFind.Native]::QueryFullProcessImageNameW($h, 0, $name, [ref]$size)) { $processes += $name.ToString() }',
  '    [void][MobingiFind.Native]::CloseHandle($h)',
  '  }',
  '}',
  "[Console]::Out.Write((ConvertTo-Json -Compress @{ named = @($named); listed = @($listed); processes = @($processes) }))",
].join('\n');

const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => typeof x === 'string' && x.trim());

// the registry and the running game, read once (hidden PowerShell) -> { named, listed, processes } - empty on any failure
function query({ execFileImpl = execFile, timeout = 15000 } = {}) {
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFileImpl('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout, encoding: 'buffer', maxBuffer: 1 << 20 }, (err, stdout) => {
        let data = {};
        if (!err) { try { data = JSON.parse(Buffer.from(stdout || '').toString('utf8').trim() || '{}'); } catch { data = {}; } }
        resolve({ named: list(data.named), listed: list(data.listed), processes: list(data.processes) });
      });
  });
}

// "D:\Games\MabinogiMobile\" or "\"D:\...\"" -> the exe in it
const exeIn = (folder) => path.win32.join(folder.trim().replace(/^"+|"+$/g, ''), EXE);

function createLocator({ env = process.env, exists = fs.existsSync, read = query, now = Date.now, retry = RETRY } = {}) {
  let found = null;
  let missedAt = -Infinity;
  let searched = '';
  let pending = null;

  async function search() {
    const tried = [];
    if (env.MOBINGI_CLI) {
      if (exists(env.MOBINGI_CLI)) return env.MOBINGI_CLI;
      tried.push(`MOBINGI_CLI ${env.MOBINGI_CLI}`);
    }
    const r = await read();
    const steps = [['레지스트리', [...r.named, ...r.listed].map(exeIn)], ['실행 중인 게임', r.processes.map((p) => exeIn(path.win32.dirname(p)))]];
    for (const [label, candidates] of steps) {
      for (const p of [...new Set(candidates)]) {
        if (exists(p)) return p;
        tried.push(p);
      }
      if (!candidates.length) tried.push(`${label} 없음`);
    }
    for (const p of DEFAULT_EXES) if (exists(p)) return p;
    tried.push('C: ~ F:\\Program Files (x86)\\MabinogiMobile', 'PATH');
    searched = `찾아본 곳: ${tried.join(' · ')}`;
    return null;
  }

  // -> the exe's path, or the bare name (PATH) when nothing was found
  async function locate() {
    if (found && exists(found)) return found;
    found = null;
    if (now() - missedAt < retry) return EXE;
    if (!pending) pending = search().finally(() => { pending = null; });
    const hit = await pending;
    if (hit) { found = hit; searched = ''; return hit; }
    missedAt = now();
    return EXE;
  }

  return { locate, searched: () => searched };
}

const shared = createLocator();

module.exports = { locate: shared.locate, searched: shared.searched, createLocator, query, exeIn, EXE, DEFAULT_EXES, ROOTS, SCRIPT };
