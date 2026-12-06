// findcli.js - where MabinogiMobile_CLI.exe is (user 12-06: a game installed somewhere other than Program Files (x86)\
// MabinogiMobile on C: - F: left another PC with "CLI 없음"). src/shared since 12-07 (the 커넥터 위치 card, clicard.js -
// the host looks with it too); before, the same file in 극악무도한 자동화 · 숙제도우미 · 무게추.
// Looked for in this order - a file counts only if it is there:
//   1. MOBINGI_CLI
//   2. the path the user picked - gone: the next step, quietly. Inside mobingi-addon (globalThis.__mobingiHost, contract 1 -
//      the add-on runs in the host's process) the host's one path (host ☰ → 커넥터 위치 지정…, read at every search: a
//      change drops what was kept) and the app's own is not used; standalone, the app's (☰ → 커넥터 위치 지정…, kept in
//      its settings: setChosen)
//   3. the game's install folder in the registry: Uninstall\MabinogiM's InstallLocation (HKLM WOW6432Node, HKLM, HKCU),
//      then any Uninstall entry whose DisplayName is 마비노기 모바일 / Mabinogi Mobile (the key's name may change)
//   4. the folder of a running MabinogiMobile.exe
//   5. Program Files (x86)\MabinogiMobile, then the Nexon launcher's Nexon\MabinogiMobile - each on C: - F:
//   6. PATH (the bare name - a missing one fails to start: 'noexe')
// 3 and 4 are one hidden PowerShell read (reads only), asked off the main thread; it failing is the same as finding
// nothing there. A path found is kept until it is gone; a search that found nothing is not run again within 30 s -
// unless forget() (the game window just appeared: the app started before the game) or a newly picked path. searched()
// says where it looked (paths only, a user folder's name left out) for the log line of a 'noexe'.
// detect() (the card's 자동 감지 and its state line): the same search without step 2, at once, and nothing it finds or
// misses is kept - locate()'s answer and its 30 s wait stay as they were.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const EXE = 'MabinogiMobile_CLI.exe';
const DRIVES = 'CDEF'.split('');
const DEFAULT_EXES = [...DRIVES.map((d) => `${d}:\\Program Files (x86)\\MabinogiMobile\\${EXE}`),
  ...DRIVES.map((d) => `${d}:\\Nexon\\MabinogiMobile\\${EXE}`)];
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

// inside mobingi-addon: the host's hook (12-06, 개발담당 1) - { path() -> string | null, pick() -> Promise<{ picked, path }> }
function hostCli(g = globalThis) {
  const hook = g.__mobingiHost;
  const c = hook && hook.contract === 1 && hook.cli;
  return c && typeof c.path === 'function' && typeof c.pick === 'function' ? c : null;
}
function hostPath(c) {
  try { const p = c.path(); return typeof p === 'string' && p ? p : null; } catch { return null; }
}
// the path the menu shows as "지정: …": the host's inside it, else the app's own
const shownPath = (own, g = globalThis) => { const c = hostCli(g); return c ? hostPath(c) : (own || null); };

// a picked file is the connector only by its name (the file picker's filter is a hint, not a rule)
const isCli = (file) => typeof file === 'string' && path.win32.basename(file).toLowerCase() === EXE.toLowerCase();
// the log line names paths, not people: a user folder's name (...\Users\<name>\...) becomes …
const masked = (p) => String(p).replace(/(\\Users\\)[^\\]+/gi, '$1…');

function createLocator({ env = process.env, exists = fs.existsSync, read = query, now = Date.now, retry = RETRY, chosen = () => null, host = () => hostCli() } = {}) {
  let found = null;
  let missedAt = -Infinity;
  let searched = '';
  let pending = null;
  let picked = chosen;
  let lastKey;                  // whose pick and which path the kept answer was found with

  // own: the user's pick counts (step 2); keep: what it looked at goes to searched() (not for detect)
  async function search({ own = true, keep = true } = {}) {
    const tried = [];
    if (env.MOBINGI_CLI) {
      if (exists(env.MOBINGI_CLI)) return env.MOBINGI_CLI;
      tried.push(`MOBINGI_CLI ${masked(env.MOBINGI_CLI)}`);
    }
    const c = host();
    const mine = !own ? null : c ? hostPath(c) : picked();
    if (isCli(mine)) {
      if (exists(mine)) return mine;
      tried.push(`${c ? '호스트에서 지정한 경로' : '지정한 경로'} ${masked(mine)}`);
    }
    const r = await read();
    const steps = [['레지스트리', [...r.named, ...r.listed].map(exeIn)], ['실행 중인 게임', r.processes.map((p) => exeIn(path.win32.dirname(p)))]];
    for (const [label, candidates] of steps) {
      for (const p of [...new Set(candidates)]) {
        if (exists(p)) return p;
        tried.push(masked(p));
      }
      if (!candidates.length) tried.push(`${label} 없음`);
    }
    for (const p of DEFAULT_EXES) if (exists(p)) return p;
    tried.push('C: ~ F: 기본 위치', 'PATH');
    if (keep) searched = `찾아본 곳: ${tried.join(' · ')}`;
    return null;
  }

  // -> the exe's path, or the bare name (PATH) when nothing was found
  async function locate() {
    const c = host();
    const key = c ? `host:${hostPath(c) || ''}` : 'own';
    if (key !== lastKey) { lastKey = key; found = null; missedAt = -Infinity; }      // into / out of the host, or its path changed
    if (found && exists(found)) return found;
    found = null;
    if (now() - missedAt < retry) return EXE;
    if (!pending) pending = search().finally(() => { pending = null; });
    const hit = await pending;
    if (hit) { found = hit; searched = ''; return hit; }
    missedAt = now();
    return EXE;
  }

  // the game window just appeared (the app was started first): the next locate() looks again at once
  function forget() { missedAt = -Infinity; }

  // the user's pick (() -> path | null): what was found before no longer counts
  function setChosen(fn) {
    picked = typeof fn === 'function' ? fn : () => null;
    found = null;
    missedAt = -Infinity;
  }

  // 자동 감지: -> the exe's path | null (no pick, no cache - see above)
  const detect = () => search({ own: false, keep: false });

  return { locate, detect, searched: () => searched, forget, setChosen };
}

// ☰ → 커넥터 위치 지정…: Electron's dialog (passed in - this file stays plain Node) -> { path } | { wrong: file name } | null
// (cancelled). Only MabinogiMobile_CLI.exe is taken; the caller saves the path and calls setChosen.
async function pick(dialog, parent, current = null) {
  const options = { title: `${EXE} 선택`, properties: ['openFile'], filters: [{ name: EXE, extensions: ['exe'] }],
    ...(current ? { defaultPath: current } : {}) };
  const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (!r || r.canceled || !r.filePaths || !r.filePaths.length) return null;
  const file = r.filePaths[0];
  return isCli(file) ? { path: file } : { wrong: path.win32.basename(file) };
}

const shared = createLocator();

module.exports = { locate: shared.locate, detect: shared.detect, searched: shared.searched, forget: shared.forget, setChosen: shared.setChosen, pick, isCli,
  hostCli, shownPath,
  createLocator, query, exeIn, masked, EXE, DEFAULT_EXES, ROOTS, SCRIPT };
