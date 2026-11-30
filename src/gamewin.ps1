# Game window tracker for the overlay (read-only window queries, nothing else).
# Prints one JSON line whenever the Mabinogi Mobile window's client area, minimized
# state or foreground state changes; exits when the overlay process is gone.
# While the overlay is being dragged (stdin "keys on" ... "keys off", 2026-12-01) it also prints
# {"type":"keys","lb":..,"esc":..} - the left mouse button and Esc as Windows has them now -
# every 50 ms when they change and twice a second anyway: a release over the game (run as
# administrator) never reaches the overlay's window, so the drag ends on this instead. Only
# those two keys, only during a drag.
# stdin "front" (the end of a drag, 2026-12-01): the game window back in front - the drag's catcher took the focus.
# Windows lets a process the foreground program started do it; answers {"type":"front","ok":..}.
# stdin "zorder <id> <hwnd>,<hwnd>,..." (2026-12-01, shared/zorder.js - only what is out of place is raised, no
# flicker): answers {"type":"zorder","id":..,"order":[..],"topmost":[..]} - those windows and the game's ("game"),
# top first, as Windows stacks them now, and which of them are always-on-top. Reads only.
# Keep this file ASCII: Windows PowerShell 5.1 reads a BOM-less script in the system
# code page, so the window title is built from character codes below.
param([int]$Owner = 0)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;

public static class ManghoGameWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  // Unicode: the ANSI entry point counts the title in code-page bytes, not characters
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);

  // during a drag only (stdin "keys on" / "keys off"): the left button and Esc, down or not
  public static volatile bool Watch = false;
  public static void Listen() {
    Thread t = new Thread(delegate () {
      try {
        string l;
        while ((l = Console.In.ReadLine()) != null) {
          l = l.Trim();
          if (l == "keys on") Watch = true; else if (l == "keys off") Watch = false;
          else if (l == "front") { string r = Front(); lock (Console.Out) { Console.Out.WriteLine(r); Console.Out.Flush(); } }
          else if (l.StartsWith("zorder ")) { string r = Z(l.Substring(7)); lock (Console.Out) { Console.Out.WriteLine(r); Console.Out.Flush(); } }
        }
      } catch (Exception) { }
    });
    t.IsBackground = true;
    t.Start();
  }
  // the game window in front again (the end of a drag: the overlay's catcher had the focus)
  public static string Front() {
    bool ok = false;
    try {
      if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) hwnd = Find();
      ok = hwnd != IntPtr.Zero && SetForegroundWindow(hwnd);
    } catch (Exception) { }
    return "{\"type\":\"front\",\"ok\":" + (ok ? "true" : "false") + "}";
  }
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  // "<id> <hwnd>,<hwnd>,..." -> those windows and the game's, top first (EnumWindows goes down the z-order), and the
  // always-on-top ones (WS_EX_TOPMOST)
  public static string Z(string arg) {
    string id = "0";
    StringBuilder o = new StringBuilder();
    StringBuilder t = new StringBuilder();
    try {
      string[] parts = arg.Trim().Split(' ');
      id = parts[0];
      long n;
      if (!long.TryParse(id, out n)) id = "0";
      System.Collections.Generic.HashSet<long> want = new System.Collections.Generic.HashSet<long>();
      if (parts.Length > 1) foreach (string s in parts[1].Split(',')) { long v; if (long.TryParse(s, out v)) want.Add(v); }
      if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) hwnd = Find();
      long game = hwnd.ToInt64();
      EnumWindows(delegate (IntPtr h, IntPtr l) {
        long v = h.ToInt64();
        bool mine = want.Contains(v);
        if (!mine && (game == 0 || v != game)) return true;
        string name = mine ? "\"" + v + "\"" : "\"game\"";
        if (o.Length > 0) o.Append(',');
        o.Append(name);
        if (mine && (GetWindowLongPtr(h, -20).ToInt64() & 0x8) != 0) { if (t.Length > 0) t.Append(','); t.Append(name); }
        return true;
      }, IntPtr.Zero);
    } catch (Exception) { }
    return "{\"type\":\"zorder\",\"id\":" + id + ",\"order\":[" + o + "],\"topmost\":[" + t + "]}";
  }
  public static string Keys() {
    bool lb = (GetAsyncKeyState(0x01) & 0x8000) != 0;
    bool esc = (GetAsyncKeyState(0x1B) & 0x8000) != 0;
    return "{\"type\":\"keys\",\"lb\":" + (lb ? "true" : "false") + ",\"esc\":" + (esc ? "true" : "false") + "}";
  }

  // the game's window title (Mabinogi Mobile, in Korean)
  static readonly string Title = new string(new char[] {
    (char)0xB9C8, (char)0xBE44, (char)0xB178, (char)0xAE30, ' ', (char)0xBAA8, (char)0xBC14, (char)0xC77C });
  static IntPtr hwnd = IntPtr.Zero;

  static IntPtr Find() {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      int n = GetWindowTextLength(h);
      if (n != Title.Length || !IsWindowVisible(h)) return true;
      StringBuilder sb = new StringBuilder(n + 1);
      GetWindowText(h, sb, n + 1);
      if (sb.ToString() == Title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static bool Found { get { return hwnd != IntPtr.Zero; } }

  // physical pixels (per-monitor DPI aware); Electron converts them to DIPs
  public static string State(int owner) {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
    if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) hwnd = Find();
    if (hwnd == IntPtr.Zero) return "{\"found\":false}";
    RECT rc;
    GetClientRect(hwnd, out rc);
    POINT pt = new POINT();
    ClientToScreen(hwnd, ref pt);
    IntPtr fg = GetForegroundWindow();
    uint pid;
    GetWindowThreadProcessId(fg, out pid);
    string front = fg == hwnd ? "game" : (owner > 0 && pid == (uint)owner ? "self" : "other");
    return "{\"found\":true,\"rect\":[" + pt.X + "," + pt.Y + "," + rc.R + "," + rc.B + "],\"minimized\":"
      + (IsIconic(hwnd) ? "true" : "false") + ",\"front\":\"" + front + "\"}";
  }

  public static bool Alive(int pid) {
    if (pid <= 0) return true;
    try { return !Process.GetProcessById(pid).HasExited; } catch (Exception) { return false; }
  }
}
'@

[ManghoGameWin]::Listen()
$last = ''
$lastKeys = ''
$n = 0
$tick = 0
while ($true) {
  if ([ManghoGameWin]::Watch) {
    # a drag: the keys every 50 ms (on a change, and every 10th tick anyway), the window every 5th
    $k = [ManghoGameWin]::Keys()
    if ($k -ne $lastKeys -or ($tick % 10) -eq 0) {
      [Console]::Out.WriteLine($k)
      [Console]::Out.Flush()
      $lastKeys = $k
    }
    $tick++
    if (($tick % 5) -ne 0) { Start-Sleep -Milliseconds 50; continue }
  } else {
    $lastKeys = ''
    $tick = 0
  }
  $s = [ManghoGameWin]::State($Owner)
  if ($s -ne $last) {
    [Console]::Out.WriteLine($s)
    [Console]::Out.Flush()
    $last = $s
  }
  $n++
  if (($n % 8) -eq 0 -and -not [ManghoGameWin]::Alive($Owner)) { exit 0 }
  if ([ManghoGameWin]::Watch) { Start-Sleep -Milliseconds 50 }
  elseif ([ManghoGameWin]::Found) { Start-Sleep -Milliseconds 250 } else { Start-Sleep -Milliseconds 2000 }
}
