// Live-агент: свои мышь и клавиатура агента в Windows (25.12, решение Ильи: отдельные от мыши и клавиатуры человека).
// Один процесс PowerShell с программой на C#, без сторонних модулей. Для обычной работы общую мышь и клавиатуру агент не берёт никогда:
//   1) элемент под точкой нажимаем через UI Automation (тот же способ, что у программ чтения с экрана);
//   2) не вышло — сообщения мыши и клавиатуры только нужному окну (PostMessage). Для сочетаний и перетаскивания «зажатые» Ctrl, Shift, Alt и
//      кнопку мыши ставим в очереди ввода этого окна (AttachThreadInput + SetKeyboardState), у человека они не зажаты;
//   3) окна двигаем и растягиваем напрямую, ползунки — через их значение.
// 27.12 (Илья: «работать в другом окне, не меняя мой фокус»): открыл программу или взял окно (a) — это «окно агента»: оно стоит ПОЗАДИ окна человека,
// нажатия ищут цель внутри него, а не под точкой экрана, и снимается оно само (v), даже закрытое другими. Вперёд его показываем один раз, в конце (r).
// Чего так нельзя: Win и Alt+Tab (они одни на всю систему), файлы из окна в окно (их ведёт сама Windows по настоящему курсору).
// Игры (25.12, Илья; так же играет Skydive): p — ввод по времени. Сначала своими нажатиями в окно игры (браузерные и обычные игры, человек работает
// дальше). Minecraft, шутеры и другие читают саму мышь — им нужен режим f r: настоящие мышь и клавиатура, игра впереди. Его включает только человек
// (control.js спрашивает), а стоит ему двинуть мышь или нажать клавишу — всё отпускаем и отдаём: «u take». Зажатое само отпускается через 8 секунд.
// Строка на вход → «ok способ» или «err …»:  c x y кнопка раз имя64 — нажать;  g x1 y1 x2 y2 — перетащить;  w x y dx dy — колесо;  t текст64;
//   m p|n мс список — пачка нажатий: точки «x,y;x,y» или надписи «имя64;имя64»;  a название64 — взять окно в работу;  v — его снимок: «view заголовок64 x y w h iw ih jpeg64 элементы64»;  в c вместо x y можно «- -»: по надписи;
//   k 17,83 — клавиши вместе;  h x y — навести;  o что64 — открыть программу или сайт;  s название64 — показать окно;
//   i название64 — об окне: «look …»;  f r|w — приготовиться к игре (r — настоящие мышь и клавиатура);  p программа — ход: D код / U код — клавиша вниз / вверх, B кнопка 1|0, M dx dy мс — повернуть, A x y — в точку, W щелчки, T текст64, S мс;  x — прервать её (без ответа)  r — забыть, куда печатал.
// Сам по себе: «u mouse» / «u keys» — человек нажимал (что именно — не смотрим)
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Threading; using System.Text; using System.Collections.Generic; using System.Windows.Automation;
public static class BsInput {
  [StructLayout(LayoutKind.Sequential)] struct MI { public int dx, dy, data; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public MI m; [FieldOffset(0)] public KI k; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public U u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] p, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [StructLayout(LayoutKind.Sequential)] struct PT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct LII { public uint size, time; }
  [StructLayout(LayoutKind.Sequential)] struct RC { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct GTI { public int size, flags; public IntPtr active, focus, capture, menu, move, caret; public RC rc; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint t, ref GTI g);
  [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] s);
  [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] s);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int k);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr r);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RC r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool EnableWindow(IntPtr h, bool on);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool alt);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern IntPtr ShellExecuteW(IntPtr h, string op, string file, string args, string dir, int show);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out PT p);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref PT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII l);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint c, uint t);
  [StructLayout(LayoutKind.Sequential)] struct FL { public int size; public IntPtr h; public int flags, count, ms; }
  [DllImport("user32.dll")] static extern bool FlashWindowEx(ref FL f);
  [DllImport("user32.dll")] static extern bool LockSetForegroundWindow(uint c);
  [DllImport("user32.dll")] static extern void NotifyWinEvent(uint e, IntPtr h, int o, int c);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h, PT p, uint f);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmInt(IntPtr h, int a, out int v, int size);
  [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr m);
  [DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr m, int i);
  [DllImport("user32.dll")] static extern uint GetMenuItemID(IntPtr m, int i);
  [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr m, uint i, uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMenuStringW(IntPtr m, uint i, StringBuilder s, int n, uint f);
  static IntPtr aw; static bool fresh;                       // окно агента; fresh — только что открыто, в нём ещё ничего не нажимали
  static readonly object Out = new object();
  static IntPtr woken;                                       // окно, которое считает себя активным, хотя впереди окно человека
  static AutomationElement target; static IntPtr window;    // куда агент «поставил курсор»: печатает туда, а не туда, где работает человек
  public static void Say(string s) { lock (Out) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  static uint Idle() { var l = new LII { size = 8 }; GetLastInputInfo(ref l); return (uint)Environment.TickCount - l.time; }
  static uint Thr(IntPtr h) { uint pid; return GetWindowThreadProcessId(h, out pid); }
  static IntPtr Top(IntPtr h) { return GetAncestor(h, 2); }
  static bool Down(int k) { return (GetAsyncKeyState(k) & 0x8000) != 0; }
  // Программа сама вышла вперёд от нажатия — сразу возвращаем окно, в котором работал человек (если он не переключает окна сам)
  static void GiveBack(IntPtr front, int ms, bool keepOnTop) {
    if (front == IntPtr.Zero) return;
    int t = Environment.TickCount;
    do {
      IntPtr now = GetForegroundWindow(); if (now != front) Guard(false);
      if (now != front) {
        if (Down(1) || Down(18) || Down(91)) return;
        woken = IntPtr.Zero; uint me = GetCurrentThreadId(), a = now == IntPtr.Zero ? 0 : Thr(now), b = Thr(front);
        if (a != 0) AttachThreadInput(me, a, true); if (b != a) AttachThreadInput(me, b, true);
        try {
          SetForegroundWindow(front);
          if (GetForegroundWindow() != front) { SwitchToThisWindow(front, false); }
          if (aw != IntPtr.Zero && Top(now) == aw) Behind(front);
          else if (keepOnTop && now != IntPtr.Zero) { SetWindowPos(now, new IntPtr(-1), 0, 0, 0, 0, 0x13); SetWindowPos(now, new IntPtr(-2), 0, 0, 0, 0, 0x13); }
        } finally { if (b != a) AttachThreadInput(me, b, false); if (a != 0) AttachThreadInput(me, a, false); }
      }
      Thread.Sleep(10);
    } while (Environment.TickCount - t < ms);
  }

  // Пока агент работает, ни одна программа не может забрать фокус сама (открытая программа, окно с вопросом): Windows сам откажет ей и мигнёт на панели задач
  static void Guard(bool on) {
    IntPtr f = GetForegroundWindow(); if (f == IntPtr.Zero) return; uint me = GetCurrentThreadId(), t = Thr(f);
    bool a = t != me && AttachThreadInput(me, t, true); try { LockSetForegroundWindow(on ? 1u : 2u); } finally { if (a) AttachThreadInput(me, t, false); }
  }

  // --- окно агента ---
  static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  static bool Seen(IntPtr h) { int c; return IsWindowVisible(h) && !(DwmInt(h, 14, out c, 4) == 0 && c != 0); }
  static RC Frame(IntPtr h) { RC r; if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RC))) != 0 || r.r <= r.l) GetWindowRect(h, out r); return r; }
  static bool In(RC r, int x, int y) { return x >= r.l && x < r.r && y >= r.t && y < r.b; }
  static string Title(IntPtr h) { var s = new StringBuilder(300); GetWindowTextW(h, s, 300); return s.ToString(); }
  static bool warm;
  static bool Chromium(IntPtr h) { return Class(h).StartsWith("Chrome_"); }
  static void Behind(IntPtr front) {                          // за окном человека. Браузеры и программы на них закрытыми не рисуют — их держим над ним, но без фокуса
    if (aw == IntPtr.Zero || aw == front) return;
    SetWindowPos(aw, Chromium(aw) ? IntPtr.Zero : front, 0, 0, 0, 0, 0x13); if (Chromium(aw)) { bool hid = Covered(aw); Raise(aw); if (hid) { NotifyWinEvent(0x800B, aw, 0, 0); Thread.Sleep(450); } }      // браузер узнаёт, что его снова видно, только по событию «окно сдвинулось»
  }
  static bool Covered(IntPtr h) { RC r = Frame(h); for (int i = 1; i < 6; i++) for (int j = 1; j < 6; j++) if (Top(WindowFromPoint(new PT { x = r.l + (r.r - r.l) * i / 6, y = r.t + (r.b - r.t) * j / 6 })) == h) return false; return true; }
  static void Raise(IntPtr h) { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x13); SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x13); }
  static List<IntPtr> Mine() {                                // само окно и всё, что оно открыло поверх себя: меню, списки, вопросы. Сверху вниз
    var all = new List<IntPtr>(); uint pid = Pid(aw);
    EnumWindows((h, l) => { if (h == aw) { all.Add(h); return true; } if (!Seen(h)) return true; RC r = Frame(h); if (r.r - r.l < 8 || r.b - r.t < 8) return true;
      int st = GetWindowLongW(h, -16); if (GetAncestor(h, 3) == aw || (Pid(h) == pid && (st & unchecked((int)0x80000000)) != 0 && (st & 0xC00000) != 0xC00000)) all.Add(h); return true; }, IntPtr.Zero);
    return all;
  }
  static IntPtr Deep(IntPtr h, int x, int y) {
    for (int i = 0; i < 12; i++) { var p = new PT { x = x, y = y }; ScreenToClient(h, ref p); var c = ChildWindowFromPointEx(h, p, 7); if (c == IntPtr.Zero || c == h) break; h = c; } return h;
  }
  static IntPtr TopAt(int x, int y) { foreach (var h in Mine()) if (In(Frame(h), x, y)) return h; return IntPtr.Zero; }
  static AutomationElement El(int x, int y) {                 // элемент под точкой: на экране или внутри окна агента (оно может быть закрыто другими)
    if (aw == IntPtr.Zero) return AutomationElement.FromPoint(new System.Windows.Point(x, y));
    var t = TopAt(x, y); if (t == IntPtr.Zero) return null; var h = Deep(t, x, y); var e = AutomationElement.FromHandle(h); var pt = new System.Windows.Point(x, y);
    var cr = new CacheRequest(); cr.Add(AutomationElement.BoundingRectangleProperty); cr.Add(AutomationElement.IsOffscreenProperty);
    for (int i = 0; i < 45; i++) {
      AutomationElement next = null; using (cr.Activate()) foreach (AutomationElement c in e.FindAll(TreeScope.Children, Condition.TrueCondition)) if (!c.Cached.IsOffscreen && c.Cached.BoundingRectangle.Contains(pt)) next = c;
      if (next == null) break; e = next;
    }
    return e;
  }
  // Все подписанные кнопки, поля и пункты окна — одним запросом. Не успело за отведённое время — обходимся без них
  class Item { public string name, kind; public uint cmd; public System.Windows.Rect r; public AutomationElement e; }
  static readonly Dictionary<int, string> Kinds = new Dictionary<int, string> { { 50000, "кнопка" }, { 50002, "галочка" }, { 50003, "список" }, { 50004, "поле" }, { 50005, "ссылка" }, { 50007, "пункт" }, { 50011, "меню" }, { 50013, "выбор" }, { 50019, "вкладка" }, { 50020, "надпись" }, { 50024, "строка дерева" }, { 50029, "строка" }, { 50030, "текст" }, { 50031, "кнопка" } };
  static List<Item> Items(List<IntPtr> tops, int ms, bool all) {
    var got = new List<Item>();
    var th = new Thread(() => { try {
      var cr = new CacheRequest(); cr.Add(AutomationElement.NameProperty); cr.Add(AutomationElement.BoundingRectangleProperty); cr.Add(AutomationElement.ControlTypeProperty);
      cr.Add(AutomationElement.IsOffscreenProperty); Condition on = Condition.TrueCondition;
      if (!all) { var ts = new List<Condition>(); foreach (int k in Kinds.Keys) ts.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.LookupById(k))); on = new OrCondition(ts.ToArray()); }
      foreach (var h in tops) { Menu(got, GetMenu(h), "", 0); var wr = Frame(h); bool web = Chromium(h); AutomationElementCollection c; using (cr.Activate()) c = AutomationElement.FromHandle(h).FindAll(TreeScope.Descendants, on);
        foreach (AutomationElement e in c) { var r = e.Cached.BoundingRectangle; if (r.IsEmpty || r.Width < 2 || r.Height < 2 || (!web && e.Cached.IsOffscreen) || r.Right < wr.l || r.Left > wr.r || r.Bottom < wr.t || r.Top > wr.b) continue; string k; Kinds.TryGetValue(e.Cached.ControlType.Id, out k); lock (got) got.Add(new Item { name = (e.Cached.Name ?? "").Trim(), kind = k ?? "", r = r, e = e }); } }
    } catch { } }); th.IsBackground = true; th.Start(); th.Join(ms);
    lock (got) return new List<Item>(got);
  }
  // Обычное меню Windows в окне позади не раскрыть — читаем все его команды сразу и отдаём нужную самому окну
  static void Menu(List<Item> got, IntPtr m, string path, int deep) {
    int n = m == IntPtr.Zero || deep > 3 ? 0 : GetMenuItemCount(m);
    for (int i = 0; i < n && i < 60; i++) { var s = new StringBuilder(200); GetMenuStringW(m, (uint)i, s, 200, 0x400); string t = s.ToString().Split('\t')[0].Replace("&", "").Trim(); if (t == "") continue; var sub = GetSubMenu(m, i);
      if (sub != IntPtr.Zero) { Menu(got, sub, path + t + " › ", deep + 1); continue; } uint id = GetMenuItemID(m, i); if (id != 0 && id != 0xFFFFFFFF && (GetMenuState(m, (uint)i, 0x400) & 3) == 0) lock (got) got.Add(new Item { name = path + t, kind = "команда меню", cmd = id }); }
  }
  // Похожи ли надписи: нейросеть могла ослышаться или прочитать «ива.cpp» вместо «ыва.cpp»
  static double Like(string a, string b) {
    a = a.ToLowerInvariant().Replace('ё', 'е').Trim(); b = b.ToLowerInvariant().Replace('ё', 'е').Trim(); if (a == "" || b == "") return 0; if (a == b) return 1;
    if (b.Length > 2 && a.Contains(b)) return .93 - Math.Min(.13, (a.Length - b.Length) / 400.0); if (a.Length > 90 || b.Length > 90 || Math.Abs(a.Length - b.Length) > Math.Max(a.Length, b.Length) * .35) return 0;
    var p = new int[b.Length + 1]; for (int j = 0; j <= b.Length; j++) p[j] = j;
    for (int i = 1; i <= a.Length; i++) { int d = p[0]; p[0] = i; for (int j = 1; j <= b.Length; j++) { int u = p[j]; p[j] = Math.Min(Math.Min(p[j], p[j - 1]) + 1, d + (a[i - 1] == b[j - 1] ? 0 : 1)); d = u; } }
    return 1 - (double)p[b.Length] / Math.Max(a.Length, b.Length);
  }
  static Item ByText(List<Item> l, string name, int x, int y, bool any) {      // any — точки нет, ищем лучшую надпись во всём окне
    Item best = null; double top = 0;
    foreach (var i in l) { double k = Like(i.name, name); if (i.cmd != 0) { k = any ? Math.Max(k, Like(i.name.Substring(i.name.LastIndexOf('›') + 1), name)) - .03 : 0; } if (k < .72) continue; if (!any) { double dx = Math.Max(0, Math.Max(i.r.Left - x, x - i.r.Right)), dy = Math.Max(0, Math.Max(i.r.Top - y, y - i.r.Bottom)), d = Math.Sqrt(dx * dx + dy * dy); if (d > 170) continue; k -= d / 1500; } if (i.kind != "" && i.kind != "текст") k += .02; if (k > top) { top = k; best = i; } }
    return best;
  }
  static System.Drawing.Bitmap Shoot(out RC f) {              // окно агента вместе с его меню, как они нарисованы, а не то, что на экране
    f = Frame(aw); var l = Mine(); foreach (var h in l) { var r = Frame(h); f.l = Math.Min(f.l, r.l); f.t = Math.Min(f.t, r.t); f.r = Math.Max(f.r, r.r); f.b = Math.Max(f.b, r.b); }
    f.r = Math.Min(f.r, f.l + 5000); f.b = Math.Min(f.b, f.t + 4000);
    var all = new System.Drawing.Bitmap(Math.Max(1, f.r - f.l), Math.Max(1, f.b - f.t), System.Drawing.Imaging.PixelFormat.Format32bppRgb); l.Reverse();
    using (var g = System.Drawing.Graphics.FromImage(all)) foreach (var h in l) {
      RC w, r = Frame(h); GetWindowRect(h, out w); int ww = w.r - w.l, wh = w.b - w.t; if (ww < 1 || wh < 1 || ww > 8000 || wh > 8000) continue;
      using (var b = new System.Drawing.Bitmap(ww, wh, System.Drawing.Imaging.PixelFormat.Format32bppRgb)) {
        using (var q = System.Drawing.Graphics.FromImage(b)) { var dc = q.GetHdc(); try { if (!PrintWindow(h, dc, 2)) PrintWindow(h, dc, 0); } finally { q.ReleaseHdc(dc); } }
        g.DrawImage(b, new System.Drawing.Rectangle(r.l - f.l, r.t - f.t, r.r - r.l, r.b - r.t), new System.Drawing.Rectangle(r.l - w.l, r.t - w.t, r.r - r.l, r.b - r.t), System.Drawing.GraphicsUnit.Pixel);
      }
    }
    return all;
  }
  // Список элементов страницы браузер собирает на своём главном потоке, и на это время замирают все его окна, в том числе то, где человек (замер 27.12: пять
  // нажатий — 5 секунд простоя). Поэтому на странице спрашиваем его, только когда картинка заметно изменилась, а нажатие в точку обходится без него
  static List<Item> last; static byte[] lastPic; static IntPtr lastFor; static bool dirty = true;      // dirty — после снимка уже что-то нажимали, список мог устареть
  static bool Known() { return !dirty && last != null && aw != IntPtr.Zero && lastFor == aw; }
  static int Differ(byte[] a, byte[] b) { if (a == null || b == null) return 9999; int d = 0; for (int i = 0; i < a.Length; i++) if (Math.Abs(a[i] - b[i]) > 12) d++; return d; }
  static int Rank(Item i) { return i.kind == "надпись" ? 2 : i.cmd != 0 ? 1 : 0; }
  static byte[] Small(System.Drawing.Bitmap b) { using (var s = new System.Drawing.Bitmap(b, 96, 54)) { var o = new byte[96 * 54]; for (int y = 0; y < 54; y++) for (int x = 0; x < 96; x++) { var c = s.GetPixel(x, y); o[y * 96 + x] = (byte)((c.R * 3 + c.G * 6 + c.B) / 10); } return o; } }
  static string B64(string s) { return s == "" ? "-" : Convert.ToBase64String(Encoding.UTF8.GetBytes(s)); }
  static string View() {                                      // ждём, пока окно перестанет меняться (не дольше 1,5 с), и снимаем
    if (aw == IntPtr.Zero || !IsWindow(aw)) { aw = IntPtr.Zero; return "view"; }
    RC f = new RC(); System.Drawing.Bitmap b = null; byte[] was = null; int t = Environment.TickCount; Thread.Sleep(90);
    while (true) { if (b != null) b.Dispose(); b = Shoot(out f); var n = Small(b); bool same = was != null && Differ(n, was) < 6; was = n; if (same || Environment.TickCount - t > 1500) break; Thread.Sleep(110); }
    double k = Math.Min(1, 1568.0 / b.Width); int iw = Math.Max(1, (int)Math.Round(b.Width * k)), ih = Math.Max(1, (int)Math.Round(b.Height * k)); string jpg;
    using (b) using (var s = new System.Drawing.Bitmap(iw, ih, System.Drawing.Imaging.PixelFormat.Format24bppRgb)) using (var m = new System.IO.MemoryStream()) {
      using (var g = System.Drawing.Graphics.FromImage(s)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(b, 0, 0, iw, ih); }
      var q = new System.Drawing.Imaging.EncoderParameters(1); q.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
      s.Save(m, Array.Find(System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg"), q); jpg = Convert.ToBase64String(m.ToArray());
    }
    var o = new List<string>(); var had = new HashSet<string>();
    // Первый раз Windows отвечает о кнопках медленнее, а страница браузера, только что показанная из-под других окон, ещё не готова — спрашиваем ещё раз
    List<Item> its; bool web = Browser(aw);
    if (web && last != null && lastFor == aw && Differ(was, lastPic) < 260) its = last;      // изменилось меньше 5% картинки: фигура на доске, буквы в поле
    else { its = Items(Mine(), warm ? 800 : 2500, false); warm = true; if (Chromium(aw) && its.Count < 8) { Thread.Sleep(500); its = Items(Mine(), 1500, false); } last = its; lastPic = was; lastFor = aw; }
    dirty = false; its.Sort((p, q) => Rank(p) - Rank(q));       // сначала то, что нажимают, потом надписи
    foreach (var i in its) { if (o.Count >= 90) break; if (i.cmd != 0) { if (o.Count < 60) o.Add(i.kind + "\t" + i.name + "\t-\t-"); continue; } bool field = i.kind == "поле" || i.kind == "текст"; if ((i.name == "" && !field) || i.r.Right < f.l || i.r.Left > f.r || i.r.Bottom < f.t || i.r.Top > f.b) continue;
      string n = i.name.Replace('\n', ' ').Replace('\r', ' '); if (n.Length > 60) n = n.Substring(0, 60) + "…"; string z = i.kind + "\t" + n + "\t" + (int)((i.r.Left + i.r.Width / 2 - f.l) * k) + "\t" + (int)((i.r.Top + i.r.Height / 2 - f.t) * k); if (had.Add(z)) o.Add(z); }
    return string.Join(" ", new object[] { "view", B64(Title(aw)), f.l, f.t, f.r - f.l, f.b - f.t, iw, ih, jpg, B64(string.Join("\n", o.ToArray())) });
  }

  // --- сообщения только нужному окну ---
  static IntPtr L(int x, int y) { return (IntPtr)((y << 16) | (x & 0xFFFF)); }
  static IntPtr At(int x, int y) { if (aw == IntPtr.Zero) return WindowFromPoint(new PT { x = x, y = y }); var t = TopAt(x, y); return t == IntPtr.Zero ? t : Deep(t, x, y); }
  static string Class(IntPtr h) { var s = new StringBuilder(200); GetClassNameW(h, s, 200); return s.ToString(); }
  static void Post(IntPtr h, uint m, long w, IntPtr l) { if (!PostMessageW(h, m, (IntPtr)w, l)) throw new Exception("окно не принимает нажатия (права администратора?)"); }
  static void PostClick(IntPtr h, int x, int y, string b, int n) {
    var p = new PT { x = x, y = y }; ScreenToClient(h, ref p); uint d = b == "r" ? 0x204u : b == "c" ? 0x207u : 0x201u; long k = b == "r" ? 2 : b == "c" ? 16 : 1;
    Post(h, 0x200, 0, L(p.x, p.y)); Thread.Sleep(15);
    for (int i = 0; i < n; i++) { Post(h, i == 1 ? d + 2 : d, k, L(p.x, p.y)); Thread.Sleep(30); Post(h, d + 1, 0, L(p.x, p.y)); Thread.Sleep(40); }
  }

  static IntPtr Ask(IntPtr h, uint m, IntPtr w, IntPtr l, uint ms) { IntPtr r; return SendMessageTimeoutW(h, m, w, l, 2, ms, out r) == IntPtr.Zero ? new IntPtr(-99) : r; }
  static void Settle(IntPtr h, int posted) { for (int i = 0; i < posted + 2; i++) { Ask(h, 0, IntPtr.Zero, IntPtr.Zero, 1000); Thread.Sleep(4); } }      // дождаться, пока окно разберёт отправленное
  static GTI Info(uint t) { var g = new GTI(); g.size = Marshal.SizeOf(typeof(GTI)); GetGUIThreadInfo(t, ref g); return g; }
  static void Aim() {                                         // печатают, ещё никуда не нажав: поле, где стоит курсор, или главное поле окна агента
    if (window != IntPtr.Zero && (!IsWindow(window) || !IsWindowVisible(window))) { window = IntPtr.Zero; target = null; }
    if (aw == IntPtr.Zero || (window != IntPtr.Zero && window != aw)) return;
    var f = Info(Thr(aw)).focus; if (f != IntPtr.Zero && f != aw && Top(f) == aw && IsWindowVisible(f)) { window = f; return; }
    IntPtr edit = IntPtr.Zero; long big = 0; EnumChildWindows(aw, (h, l) => { string c = Class(h); if ((c.IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0 || c == "Scintilla") && IsWindowVisible(h)) { RC r; GetWindowRect(h, out r); long s = (long)(r.r - r.l) * (r.b - r.t); if (s > big) { big = s; edit = h; } } return true; }, IntPtr.Zero);
    if (edit != IntPtr.Zero) { window = edit; return; }
    bool had = window != IntPtr.Zero; window = aw; if (had) return; Item m = null; foreach (var i in Items(new List<IntPtr> { aw }, 900, false)) if (i.kind == "поле" || i.kind == "текст") { if (m == null || i.r.Width * i.r.Height > m.r.Width * m.r.Height) m = i; }
    if (m != null) { target = m.e; var h = At((int)(m.r.Left + m.r.Width / 2), (int)(m.r.Top + m.r.Height / 2)); if (h != IntPtr.Zero) window = h; }
  }
  static bool Filled() {                                      // только что открытая программа показала старый документ (Блокнот в Windows 11 так делает) — дописывать в него нельзя
    string c = Class(window); if (c.IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0) return (long)Ask(window, 14, IntPtr.Zero, IntPtr.Zero, 500) > 0;
    var v = target == null ? null : Pat<ValuePattern>(target, ValuePattern.Pattern); try { return v != null && (v.Current.Value ?? "").Trim() != ""; } catch { return false; }
  }
  static IntPtr KeyWindow() {                                 // кому идут клавиши: поле с курсором внутри окна агента
    Aim(); if (window == IntPtr.Zero) throw new Exception("сначала нажми в том окне, где работаешь");
    var f = Info(Thr(window)).focus; if (f != IntPtr.Zero && Top(f) == Top(window)) return f;
    return Class(window) == "Chrome_RenderWidgetHostHWND" ? GetAncestor(window, 1) : window;
  }
  // Браузеры и современные программы не слушают клавиши, пока считают себя неактивными. Говорим окну, что оно активно; впереди при этом остаётся окно человека
  static void Wake(IntPtr h) {
    IntPtr top = Top(h), front = GetForegroundWindow(); string c = Class(top);
    if (top == woken || top == front) return;
    Rest();
    if (!(c.StartsWith("Chrome_") || c.StartsWith("HwndWrapper") || c.StartsWith("Mozilla") || c.StartsWith("Qt"))) return;
    bool same = Thr(top) == Thr(front);                       // два окна одного браузера, в другом — человек: отключённому окну Windows не отдаст фокус, а само оно станет активным
    if (same) EnableWindow(top, false);
    try { Ask(top, 6, (IntPtr)1, IntPtr.Zero, 500); } finally { if (same) EnableWindow(top, true); }
    Ask(h, 7, IntPtr.Zero, IntPtr.Zero, 500); woken = top; Thread.Sleep(30);
  }
  static void Rest() { var t = woken; woken = IntPtr.Zero; if (t != IntPtr.Zero && t != GetForegroundWindow()) { Ask(t, 8, IntPtr.Zero, IntPtr.Zero, 300); Ask(t, 6, IntPtr.Zero, IntPtr.Zero, 300); } }
  // Сделать, пока эти клавиши «зажаты» — только для окна h
  static void Holding(IntPtr h, int[] held, Action act) {
    uint me = GetCurrentThreadId(), t = Thr(h);
    if (t == Thr(GetForegroundWindow())) { int s = Environment.TickCount; while (Idle() < 200 && Environment.TickCount - s < 3000) Thread.Sleep(20); }     // человек печатает в соседнем окне той же программы — ловим паузу, чтобы его буква не стала сочетанием
    if (Ask(h, 0, IntPtr.Zero, IntPtr.Zero, 2000) == new IntPtr(-99)) throw new Exception("программа не отвечает");
    if (!AttachThreadInput(me, t, true)) throw new Exception("окно не принимает клавиши (права администратора?)");
    var was = new byte[256]; var now = new byte[256];
    try {
      GetKeyboardState(was); Array.Copy(was, now, 256); foreach (int k in new[] { 1, 16, 17, 18, 160, 161, 162, 163, 164, 165 }) now[k] = 0;
      foreach (int k in held) { now[k] = 0x80; if (k >= 16 && k <= 18) now[160 + (k - 16) * 2] = 0x80; }
      SetKeyboardState(now); act();
    } finally { foreach (int k in held) { was[k] = 0; if (k >= 16 && k <= 18) was[160 + (k - 16) * 2] = 0; } SetKeyboardState(was); AttachThreadInput(me, t, false); }
  }
  static void PostKey(IntPtr h, int vk, bool up, bool alt) {
    long l = 1L | (long)MapVirtualKeyW((uint)vk, 0) << 16 | (Ext(vk) ? 1L << 24 : 0) | (alt ? 1L << 29 : 0) | (up ? 3L << 30 : 0);
    Post(h, (alt ? 0x104u : 0x100u) + (up ? 1u : 0), vk, new IntPtr(unchecked((int)l)));
  }
  // --- игра: ввод по времени ---
  static readonly object Held = new object(); static readonly List<int> keys = new List<int>(), buttons = new List<int>();
  static volatile bool cancel, real, playing, taken; static int lastOurs, keepTill, px, py, grace; static IntPtr gw; static Thread job;
  static void Send(INPUT i) { bool ok = SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) == 1; lastOurs = Environment.TickCount; if (!ok) throw new Exception("Windows не принял ввод (игра запущена с правами администратора?)"); }
  static void RealMouse(int dx, int dy, int data, uint flags) { var i = new INPUT(); i.u.m.dx = dx; i.u.m.dy = dy; i.u.m.data = data; i.u.m.flags = flags; Send(i); }
  static void KeyTo(int vk, bool up) {
    if (real) { var i = new INPUT { type = 1 }; i.u.k.vk = (ushort)vk; i.u.k.scan = (ushort)MapVirtualKeyW((uint)vk, 0); i.u.k.flags = 8u | (Ext(vk) ? 1u : 0) | (up ? 2u : 0); Send(i); }        // скан-код: игры смотрят на клавишу, а не на букву
    else PostKey(gw, vk, up, false);
  }
  static long Mk() { long m = 0; foreach (int b in buttons) m |= b == 0 ? 1L : b == 1 ? 2L : 16L; return m; }
  static void Moved() { var p = new PT { x = px, y = py }; ScreenToClient(gw, ref p); Post(gw, 0x200, Mk(), L(p.x, p.y)); }
  static void ButtonTo(int b, bool up) {
    if (real) { RealMouse(0, 0, 0, b == 0 ? (up ? 4u : 2u) : b == 1 ? (up ? 16u : 8u) : (up ? 64u : 32u)); return; }
    var p = new PT { x = px, y = py }; ScreenToClient(gw, ref p); Post(gw, (b == 0 ? 0x201u : b == 1 ? 0x204u : 0x207u) + (up ? 1u : 0), Mk(), L(p.x, p.y));
  }
  static void KeyHold(int vk, bool down) { lock (Held) { if (down == keys.Contains(vk)) return; if (down) keys.Add(vk); else keys.Remove(vk); KeyTo(vk, !down); } }
  static void ButtonHold(int b, bool down) { lock (Held) { if (down == buttons.Contains(b)) return; if (down) buttons.Add(b); else buttons.Remove(b); ButtonTo(b, !down); } }
  static void LetGo() { lock (Held) { foreach (int k in keys.ToArray()) { keys.Remove(k); try { KeyTo(k, true); } catch { } } foreach (int b in buttons.ToArray()) { buttons.Remove(b); try { ButtonTo(b, true); } catch { } } } }
  static void Pause(int ms) { int t = Environment.TickCount; do { if (taken) throw new Exception("taken"); if (cancel) throw new Exception("прервано"); int left = ms - (Environment.TickCount - t); if (left <= 0) return; Thread.Sleep(Math.Min(left, 15)); } while (true); }
  static void Face(IntPtr top) {                              // вывести игру вперёд: настоящий ввод идёт только туда
    if (IsIconic(top)) ShowWindow(top, 9);
    for (int i = 0; i < 40 && GetForegroundWindow() != top; i++) {
      var now = GetForegroundWindow(); uint me = GetCurrentThreadId(), a = now == IntPtr.Zero ? 0 : Thr(now), b = Thr(top);
      if (i > 2) { KeyTo(18, false); KeyTo(18, true); }       // Windows не пускает вперёд программу, которой человек не касался; после нажатия Alt — пускает
      if (a != 0) AttachThreadInput(me, a, true); if (b != a) AttachThreadInput(me, b, true);
      try { SetForegroundWindow(top); if (GetForegroundWindow() != top) SwitchToThisWindow(top, true); } finally { if (b != a) AttachThreadInput(me, b, false); if (a != 0) AttachThreadInput(me, a, false); }
      Thread.Sleep(50);
    }
    if (GetForegroundWindow() != top) throw new Exception("не получилось вывести игру вперёд");
  }
  // Приготовиться к ходу: настоящий ввод — вывести игру вперёд
  static void Ready(bool r) {
    if (window == IntPtr.Zero) throw new Exception("сначала покажи окно игры: window");
    var top = Top(window); bool first = !playing || gw == IntPtr.Zero || Top(gw) != top || real != r;
    if (first) { Calm(false); LetGo(); real = r; if (r) { gw = top; Face(top); } else { gw = KeyWindow(); RC c; GetWindowRect(gw, out c); px = (c.l + c.r) / 2; py = (c.t + c.b) / 2; } taken = false; lastOurs = Environment.TickCount; grace = lastOurs + 1200; playing = true; Thread.Sleep(r ? 150 : 0); }
    else if (r && GetForegroundWindow() != top) Face(top);
    if (!r) Wake(gw);
  }
  static void Play(string[] prog) {
    if (!playing) throw new Exception("taken");
    keepTill = int.MaxValue;
    try {
      foreach (string s in prog) {
        var a = s.Split(' '); Func<int, int> N = i => int.Parse(a[i]);
        if (taken || cancel) Pause(0);
        switch (a[0]) {
          case "D": KeyHold(N(1), true); break;
          case "U": KeyHold(N(1), false); break;
          case "B": ButtonHold(N(1), a[2] == "1"); break;
          case "S": Pause(N(1)); break;
          case "W": if (real) RealMouse(0, 0, N(1) * 120, 0x800); else Post(gw, 0x20A, (long)(N(1) * 120) << 16 | Mk(), L(px, py)); break;
          case "A":
            if (real) { int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79); RealMouse((int)Math.Round((N(1) - vx) * 65535.0 / (vw - 1)), (int)Math.Round((N(2) - vy) * 65535.0 / (vh - 1)), 0, 0xC001); }
            else { px = N(1); py = N(2); Moved(); }
            break;
          case "M": {                                         // поворот: плавно, 100 раз в секунду
            int n = Math.Max(1, N(3) / 10), gx = 0, gy = 0, t = Environment.TickCount;
            for (int i = 1; i <= n; i++) { int x = (int)Math.Round(N(1) * (double)i / n), y = (int)Math.Round(N(2) * (double)i / n); if (x != gx || y != gy) { if (real) RealMouse(x - gx, y - gy, 0, 1); else { px += x - gx; py += y - gy; Moved(); } gx = x; gy = y; } int rest = t + i * 10 - Environment.TickCount; if (rest > 0) Pause(rest); else if (i % 5 == 0) Pause(0); }
            break;
          }
          case "T": foreach (char c in S(a[1])) { if (c == '\n') { KeyTo(13, false); Thread.Sleep(20); KeyTo(13, true); } else if (real) { var i = new INPUT { type = 1 }; i.u.k.scan = c; i.u.k.flags = 4; Send(i); i.u.k.flags = 6; Send(i); } else Post(gw, 0x102, c, (IntPtr)1); Pause(12); } break;
        }
      }
      if (!real) Settle(gw, 2);
      keepTill = Environment.TickCount + 8000;                // зажатое держим, пока агент думает над следующим ходом, но не вечно
    } catch { LetGo(); throw; }
  }
  static void EndGame() { if (playing) Calm(true); LetGo(); playing = real = taken = false; gw = IntPtr.Zero; }
  static string Why(Exception x) { while (x.InnerException != null) x = x.InnerException; return "err " + Convert.ToBase64String(Encoding.UTF8.GetBytes(x.Message)); }
  static void Join() { var t = job; if (t != null) t.Join(); job = null; }
  // Строка целиком: игра идёт отдельным потоком, чтобы «x» прервало её посередине; остальное ждёт своей очереди
  public static void Take(string line) {
    if (line == "x") { cancel = true; Join(); LetGo(); cancel = false; return; }
    Join();
    if (line.StartsWith("p ")) {
      job = new Thread(() => { Aware(); string say; try { Play(line.Substring(2).Split(';')); say = "ok play"; } catch (Exception x) { say = Why(x); } Say(say); }); job.IsBackground = true; job.Start(); return;
    }
    try { if (line.StartsWith("f ")) { Ready(line[2] == 'r'); Say("ok ready"); return; } if (playing && line[0] != 's') EndGame(); Say("ok " + Run(line)); } catch (Exception x) { Say(Why(x)); }
  }
  public static void Bye() { cancel = true; Join(); EndGame(); }

  static bool Ext(int vk) { return (vk >= 33 && vk <= 40) || vk == 45 || vk == 46 || vk == 91 || vk == 93; }

  // --- элементы программ ---
  static string Name(AutomationElement e) { try { return (e.Current.Name ?? "").Trim(); } catch { return ""; } }
  static bool Same(string a, string b) { a = a.ToLowerInvariant(); b = b.ToLowerInvariant(); return a == b || (b.Length > 2 && a.Contains(b)); }
  static double Dist(AutomationElement e, int x, int y) { var r = e.Current.BoundingRectangle; if (r.IsEmpty) return 1e9; double dx = Math.Max(0, Math.Max(r.Left - x, x - r.Right)), dy = Math.Max(0, Math.Max(r.Top - y, y - r.Bottom)); return Math.Sqrt(dx * dx + dy * dy); }
  static AutomationElement Find(int x, int y, string name, out Item hit) {  // элемент под точкой; назвали надпись, а под точкой не она — ближайший с такой или похожей надписью (промах до 170 точек)
    AutomationElement e = null; hit = null; try { e = El(x, y); } catch { }
    if (name == "") return e;
    var up = e; for (int i = 0; i < 3 && up != null; i++) { if (Same(Name(up), name)) return up; try { up = TreeWalker.ControlViewWalker.GetParent(up); } catch { break; } }
    var tops = aw != IntPtr.Zero ? Mine() : new List<IntPtr> { Top(At(x, y)) }; hit = ByText(Items(tops, 1500, true), name, x, y, false);
    return hit != null ? hit.e : e;
  }
  static T Pat<T>(AutomationElement e, AutomationPattern p) where T : class { object o; try { return e.TryGetCurrentPattern(p, out o) ? o as T : null; } catch { return null; } }
  static bool Press(AutomationElement e) {                    // нажать без мыши: кнопка, ссылка, галочка, пункт списка, вкладка, меню
    for (int i = 0; i < 3 && e != null; i++) {
      var v = Pat<InvokePattern>(e, InvokePattern.Pattern); if (v != null) { Later(() => v.Invoke()); return true; }
      var t = Pat<TogglePattern>(e, TogglePattern.Pattern); if (t != null) { Later(() => t.Toggle()); return true; }
      var s = Pat<SelectionItemPattern>(e, SelectionItemPattern.Pattern); if (s != null) { Later(() => s.Select()); return true; }
      var x = Pat<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern); if (x != null && x.Current.ExpandCollapseState != ExpandCollapseState.LeafNode) { Later(() => { if (x.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) x.Expand(); else x.Collapse(); }); return true; }
      var ct = e.Current.ControlType; if (ct != ControlType.Text && ct != ControlType.Image) return false;      // надпись внутри кнопки — смотрим на саму кнопку
      try { e = TreeWalker.ControlViewWalker.GetParent(e); } catch { return false; }
    }
    return false;
  }
  static void Later(Action a) {                               // кнопка, открывшая окно с вопросом, не отвечает, пока его не закроют, — не ждём
    Exception err = null; var t = new Thread(() => { try { a(); } catch (Exception x) { err = x; } }); t.IsBackground = true; t.Start(); t.Join(1500); if (err != null) throw err;
  }
  static bool Editable(AutomationElement e) { var c = e.Current.ControlType; return (c == ControlType.Edit || c == ControlType.Document || c == ControlType.ComboBox) && e.Current.IsEnabled; }

  static bool Wpf(IntPtr h) { return Class(Top(h)).StartsWith("HwndWrapper"); }
  const string WpfHint = "Напиши в name точную надпись, а вместо двойного нажатия, правой кнопки и перетаскивания — клавиши: enter, shift+f10, стрелки, ctrl+x и ctrl+v";
  static string Did(string how, AutomationElement e) { string n = e == null ? "" : Name(e); if (n.Length > 80) n = n.Substring(0, 80); return how + " " + B64(n); }
  static string Click(int x, int y, string b, int n, string name) {
    Item hit; AutomationElement e; fresh = false;
    if (x == int.MinValue) {                                  // только надпись: ищем её в окне агента, а без него — в окне человека
      if (name == "") throw new Exception("нужна точка или надпись");
      hit = Known() ? ByText(last, name, 0, 0, true) : null; if (hit == null) hit = ByText(Items(aw != IntPtr.Zero ? Mine() : new List<IntPtr> { GetForegroundWindow() }, 2500, true), name, 0, 0, true); if (hit == null) throw new Exception("не нашёл надписи «" + name + "»"); e = hit.e;
      if (hit.cmd != 0) { Post(aw != IntPtr.Zero ? aw : GetForegroundWindow(), 0x111, hit.cmd, IntPtr.Zero); return "menu " + B64(hit.name); }
    } else if (!Browser(aw != IntPtr.Zero ? aw : Top(At(x, y)))) e = Find(x, y, name, out hit);
    else { hit = null; e = null; if (name != "") { if (Known()) { hit = ByText(last, name, x, y, false); if (hit != null) e = hit.e; } else e = Find(x, y, name, out hit); } }
    if (hit != null && !hit.r.Contains(new System.Windows.Point(x, y))) { x = (int)(hit.r.Left + hit.r.Width / 2); y = (int)(hit.r.Top + hit.r.Height / 2); }
    IntPtr h = At(x, y); target = null; window = h;
    if (e != null && Editable(e)) target = e;
    string cls = Class(h); bool own = cls == "Button" || cls.StartsWith("WindowsForms10.BUTTON");      // у обычной кнопки Windows своё окно: UI Automation вытащил бы программу вперёд, сообщение — нет
    // На странице — всегда мышью в точку (27.12): «нажатие» через UI Automation шлёт только click без самой мыши, и доска, карта или рисунок, которые
    // ждут pointerdown, его не замечают. Окну браузера сообщения доходят и закрытому
    if (b == "l" && n == 1 && e != null && target == null && !own && !Browser(Top(h))) { try { if (Press(e)) return Did("element", e); } catch (ElementNotEnabledException) { throw new Exception("эта кнопка сейчас неактивна"); } catch { } }
    if (h == IntPtr.Zero) throw new Exception("под точкой нет окна");
    if (own && aw != IntPtr.Zero && b == "l") { for (int i = 0; i < n; i++) Post(h, 0xF5, 0, IntPtr.Zero); return Did("window", e); }       // закрытая другими кнопка обычному нажатию не верит: проверяет, она ли под курсором
    if (Wpf(h)) {                                             // WPF не верит нажатию, пока настоящий курсор не над ним: полю ставим курсор сами, остальное — честный отказ
      if (target == null || b != "l") throw new Exception("эта программа принимает только обычное нажатие на кнопки, поля и пункты. " + WpfHint);
      IntPtr front = GetForegroundWindow(); target.SetFocus(); GiveBack(front, 60, false); return Did("element", e);
    }
    PostClick(h, x, y, b, n);
    return Did("window", e);
  }
  // Пачка нажатий: все точки известны заранее, поэтому между ними ничего не ждём (gap — мс, 0 — сразу). Надписи ищем одним проходом до первого нажатия
  static string Many(string kind, int gap, string[] list) {
    var pts = new List<PT>(); fresh = false; target = null;
    if (kind == "n") {
      var all = Known() && Array.TrueForAll(list, x => last.Exists(i => string.Equals(i.name, S(x), StringComparison.OrdinalIgnoreCase))) ? last : Items(aw != IntPtr.Zero ? Mine() : new List<IntPtr> { GetForegroundWindow() }, 4000, true); var miss = new List<string>();
      foreach (var x in list) { string n = S(x); Item hit = null; foreach (var i in all) if (string.Equals(i.name, n, StringComparison.OrdinalIgnoreCase)) hit = i; if (hit == null) hit = ByText(all, n, 0, 0, true); if (hit == null) miss.Add(n); else pts.Add(new PT { x = (int)(hit.r.Left + hit.r.Width / 2), y = (int)(hit.r.Top + hit.r.Height / 2) }); }
      if (miss.Count > 0) throw new Exception("ничего не нажал, нет надписей: " + string.Join(", ", miss.ToArray()));
    } else foreach (var x in list) { var a = x.Split(','); pts.Add(new PT { x = int.Parse(a[0]), y = int.Parse(a[1]) }); }
    var hs = new IntPtr[pts.Count]; for (int i = 0; i < hs.Length; i++) { hs[i] = At(pts[i].x, pts[i].y); if (hs[i] == IntPtr.Zero) throw new Exception("под точкой " + (i + 1) + " нет окна, ничего не нажал"); }
    int t = Environment.TickCount;
    for (int i = 0; i < hs.Length; i++) { var q = pts[i]; ScreenToClient(hs[i], ref q); if (aw != IntPtr.Zero && Class(hs[i]).IndexOf("BUTTON", StringComparison.OrdinalIgnoreCase) >= 0) { Post(hs[i], 0xF5, 0, IntPtr.Zero); continue; } Post(hs[i], 0x200, 0, L(q.x, q.y)); Post(hs[i], 0x201, 1, L(q.x, q.y)); Post(hs[i], 0x202, 0, L(q.x, q.y)); if (gap > 0) Thread.Sleep(gap); window = hs[i]; }
    int ms = Environment.TickCount - t; Settle(hs[hs.Length - 1], 1); return "many " + ms;
  }
  static string Type(string s) {
    Aim(); if (fresh && window != IntPtr.Zero && Filled()) throw new Exception("в открывшемся окне уже есть чужой текст, дописывать в него не стал. Создай новый документ (key ctrl+n) или нажми туда, куда печатать"); fresh = false;
    if (window == IntPtr.Zero) throw new Exception("сначала нажми на поле, куда печатать");
    string cls = Class(window);
    if (cls.Contains("Edit") || cls.Contains("EDIT") || cls == "Scintilla") {        // обычное поле Windows: символы — прямо ему, в место курсора
      foreach (char c in s) { Post(window, 0x102, c == '\n' ? 13 : c, (IntPtr)1); Thread.Sleep(2); } return "window";
    }
    var v = target == null ? null : Pat<ValuePattern>(target, ValuePattern.Pattern);
    if (v != null && !v.Current.IsReadOnly) {                 // поле в браузере и современных программах: дописываем к тому, что есть
      string old = v.Current.Value ?? "", want = old + s;
      Later(() => v.SetValue(want)); Thread.Sleep(60);
      try { if ((v.Current.Value ?? "").Replace("\r", "").Contains(s.Replace("\r", "").Trim())) return "element"; } catch { }
    }
    var h = KeyWindow(); Wake(h);
    foreach (char c in s) { if (c == '\n' || c == '\t') { int k = c == '\t' ? 9 : 13; PostKey(h, k, false, false); PostKey(h, k, true, false); Settle(h, 2); } else Post(h, 0x102, c, (IntPtr)1); Thread.Sleep(3); }
    Settle(h, 3); return "window";
  }
  static string Keys(int[] k) {
    bool alt = Array.IndexOf(k, 18) >= 0, ctrl = Array.IndexOf(k, 17) >= 0;
    if (Array.IndexOf(k, 91) >= 0 || (alt && Array.IndexOf(k, 9) >= 0) || (ctrl && Array.IndexOf(k, 27) >= 0)) throw new Exception("Win, Alt+Tab и Ctrl+Esc — одни на всю систему, у человека сменилось бы окно. Программу или сайт открой действием open, нужное окно покажи действием window");
    if (Array.IndexOf(k, 44) >= 0) throw new Exception("снимок экрана у тебя и так есть: get_frames");
    var h = KeyWindow(); fresh = false; var held = Array.FindAll(k, v => v >= 16 && v <= 18); var main = Array.FindAll(k, v => v < 16 || v > 18);
    if (alt && main.Length == 1 && main[0] == 115) { Post(Top(h), 0x112, 0xF060, IntPtr.Zero); return "window"; }
    if (main.Length == 0) { main = held; held = new int[0]; }
    Wake(h); bool sys = alt && !ctrl;
    Action press = () => { foreach (int v in held) PostKey(h, v, false, sys); foreach (int v in main) PostKey(h, v, false, sys); Settle(h, held.Length + main.Length * 2); foreach (int v in main) PostKey(h, v, true, sys); Settle(h, main.Length); };
    Holding(h, held, press); foreach (int v in held) PostKey(h, v, true, false); Settle(h, held.Length);
    return "window";
  }
  static string Wheel(int x, int y, int dx, int dy) {
    IntPtr h = At(x, y); if (h == IntPtr.Zero) throw new Exception("под точкой нет окна"); IntPtr l = L(x, y);
    if (Wpf(h)) {
      var e = El(x, y); ScrollPattern p = null;
      while (e != null && (p = Pat<ScrollPattern>(e, ScrollPattern.Pattern)) == null) e = TreeWalker.ControlViewWalker.GetParent(e);
      if (p == null) throw new Exception("здесь нечего прокручивать");
      for (int i = 0; i < 3 * Math.Max(Math.Abs(dx), Math.Abs(dy)); i++) p.Scroll(dx == 0 || !p.Current.HorizontallyScrollable ? ScrollAmount.NoAmount : dx > 0 ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement, dy == 0 || !p.Current.VerticallyScrollable ? ScrollAmount.NoAmount : dy > 0 ? ScrollAmount.SmallDecrement : ScrollAmount.SmallIncrement);
      return "element";
    }
    for (int i = 0; i < Math.Abs(dy); i++) { Post(h, 0x20A, (long)(dy > 0 ? 120 : -120) << 16, l); Thread.Sleep(15); }
    for (int i = 0; i < Math.Abs(dx); i++) { Post(h, 0x20E, (long)(dx > 0 ? 120 : -120) << 16, l); Thread.Sleep(15); }
    return "window";
  }
  static string Drag(int x, int y, int u, int v) {
    IntPtr h = At(x, y), top = Top(h); if (h == IntPtr.Zero) throw new Exception("под точкой нет окна"); window = h; target = null;
    int hit = (int)Ask(h, 0x84, IntPtr.Zero, L(x, y), 1000); if (hit == -1 && h != top) hit = (int)Ask(top, 0x84, IntPtr.Zero, L(x, y), 1000);
    if (hit == 2 || (hit >= 10 && hit <= 17)) {               // заголовок — двигаем окно, край — растягиваем
      if (hit == 2 && IsZoomed(top)) ShowWindow(top, 4);
      RC r; GetWindowRect(top, out r); int dx = u - x, dy = v - y;
      if (hit == 2) { r.l += dx; r.r += dx; r.t += dy; r.b += dy; }
      if (hit == 10 || hit == 13 || hit == 16) r.l += dx; if (hit == 11 || hit == 14 || hit == 17) r.r += dx; if (hit >= 12 && hit <= 14) r.t += dy; if (hit >= 15) r.b += dy;
      SetWindowPos(top, IntPtr.Zero, r.l, r.t, r.r - r.l, r.b - r.t, 0x14); return "window";
    }
    if (Slide(x, y, u, v)) return "element"; if (Wpf(h)) throw new Exception("эта программа не даёт перетаскивать без курсора человека. " + WpfHint);
    var p = new PT { x = x, y = y }; ScreenToClient(h, ref p); uint t = Thr(h); string stuck = null;
    Holding(h, new[] { 1 }, () => {
      Post(h, 0x200, 0, L(p.x, p.y)); Post(h, 0x201, 1, L(p.x, p.y)); Settle(h, 2);
      for (int i = 1; i <= 14; i++) {
        double k = i / 14.0; Post(h, 0x200, 1, L(p.x + (int)Math.Round((u - x) * k), p.y + (int)Math.Round((v - y) * k))); Settle(h, 1);
        var cap = Info(t).capture; if (cap != IntPtr.Zero && Class(cap) == "CLIPBRDWNDCLASS") { stuck = "ole"; PostKey(cap, 27, false, false); PostKey(cap, 27, true, false); Thread.Sleep(60); break; }      // дальше Windows пошла бы за настоящим курсором — отменяем
      }
      Post(h, 0x202, 0, L(p.x + u - x, p.y + v - y)); Settle(h, 1);
    });
    if (stuck != null) throw new Exception("такое перетаскивание Windows ведёт по курсору человека, я его отменил. Файлы перенеси командой через run_task или вырежи и вставь, на странице поищи кнопку вместо перетаскивания");
    return "window";
  }
  static bool Slide(int x, int y, int u, int v) {             // ползунок: сразу его значение
    try {
      var e = El(x, y);
      for (int i = 0; i < 3 && e != null; i++) {
        var p = Pat<RangeValuePattern>(e, RangeValuePattern.Pattern); var c = e.Current.ControlType;
        if (p != null && !p.Current.IsReadOnly && (c == ControlType.Slider || c == ControlType.ScrollBar)) {
          var r = e.Current.BoundingRectangle; bool tall = r.Height > r.Width; double k = tall ? (v - r.Top) / r.Height : (u - r.Left) / r.Width; if (tall && c == ControlType.Slider) k = 1 - k;
          double a = p.Current.Minimum, b = p.Current.Maximum, want = a + Math.Max(0, Math.Min(1, k)) * (b - a), st = p.Current.SmallChange; if (st > 0 && c == ControlType.Slider) want = a + Math.Round((want - a) / st) * st;
          Later(() => p.SetValue(want)); return true;
        }
        e = TreeWalker.ControlViewWalker.GetParent(e);
      }
    } catch { }
    return false;
  }
  static string Open(string s) {                              // программа, файл или сайт; без параметров запуска
    if (!System.Text.RegularExpressions.Regex.IsMatch(s, @"^(https?://\S+|[A-Za-z]:\\[^:]*|[^:/\\]+)$")) throw new Exception("открыть можно сайт (https://…), программу по имени (notepad, chrome) или файл по полному пути");
    exes.Clear(); bool web = s.StartsWith("http"); string exe = web ? "" : System.IO.Path.GetFileNameWithoutExtension(s).ToLowerInvariant(); IntPtr front = GetForegroundWindow(); var was = Tops();
    if ((long)ShellExecuteW(IntPtr.Zero, "open", s, null, null, 4) <= 32) throw new Exception("не нашлось: " + s);
    IntPtr got = IntPtr.Zero; int t = Environment.TickCount, w;
    while (got == IntPtr.Zero && (w = Environment.TickCount - t) < 9000) {      // ждём её окно; программа, которая уже была открыта, могла показать своё старое
      Thread.Sleep(40); GiveBack(front, 0, false); var now = Tops();
      foreach (var p in now) if (!was.ContainsKey(p.Key)) { got = p.Key; break; }
      if (got == IntPtr.Zero && w > 1200) foreach (var p in now) if (p.Key != front && was[p.Key] != p.Value && (web ? Browser(p.Key) : Exe(p.Key) == exe)) { got = p.Key; break; }
      if (got == IntPtr.Zero && w > 3500) foreach (var p in now) if (web ? Browser(p.Key) : Exe(p.Key) == exe) { got = p.Key; break; }
      if (got != IntPtr.Zero && was.ContainsKey(got) == false) { Thread.Sleep(250); if (!Seen(got)) got = IntPtr.Zero; }      // заставка мелькнула и пропала — ждём настоящее окно
    }
    if (got == IntPtr.Zero) return "open";
    try { System.Diagnostics.Process.GetProcessById((int)Pid(got)).WaitForInputIdle(2000); } catch { }
    aw = got; window = IntPtr.Zero; target = null; fresh = true; GiveBack(front, 0, false); Behind(GetForegroundWindow()); return "open " + B64(Title(aw));
  }
  static readonly Dictionary<uint, string> exes = new Dictionary<uint, string>();      // спрашивать у Windows каждый раз дорого: пока ждали окно, это занимало целое ядро
  static string Exe(IntPtr h) { uint p = Pid(h); string s; if (exes.TryGetValue(p, out s)) return s; try { using (var q = System.Diagnostics.Process.GetProcessById((int)p)) s = q.ProcessName.ToLowerInvariant(); } catch { s = ""; } return exes[p] = s; }
  static bool Browser(IntPtr h) { string c = Class(h); return c == "Chrome_WidgetWin_1" || c.StartsWith("Mozilla"); }
  static Dictionary<IntPtr, string> Tops() {                  // окна программ на экране, сверху вниз
    var o = new Dictionary<IntPtr, string>(); EnumWindows((h, l) => { if (Seen(h) && GetAncestor(h, 3) == h && (GetWindowLongW(h, -20) & 0x80) == 0 && Class(h) != "Progman") { string t = Title(h); RC r = Frame(h); if (t != "" && (IsIconic(h) || (r.r - r.l > 120 && r.b - r.t > 80))) o[h] = t; } return true; }, IntPtr.Zero); return o;
  }
  static string Work(string name) {                           // взять окно в работу: не поднимаем и фокус не трогаем
    IntPtr h = ByName(name), front = GetForegroundWindow(); aw = h; window = IntPtr.Zero; target = null; fresh = false;
    if (IsIconic(h)) ShowWindow(h, 4); GiveBack(front, 0, false); if (h != front && (Chromium(h) || IsIconic(h))) Behind(front); return "window " + B64(Title(h));
  }
  static void Reveal() {                                      // закончил: показать сделанное. Человек занят — только мигнём на панели задач, чтобы не закрыть ему работу
    var h = aw; aw = IntPtr.Zero; fresh = false; if (h == IntPtr.Zero || !IsWindow(h) || h == GetForegroundWindow()) return;
    if (Idle() > 1500) Raise(h); else { var f = new FL { size = Marshal.SizeOf(typeof(FL)), h = h, flags = 14, count = 3 }; FlashWindowEx(ref f); }
  }
  static IntPtr ByName(string name) {
    var all = new List<string>(); IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { var s = new StringBuilder(300); if (IsWindowVisible(h) && GetWindowTextW(h, s, 300) > 0 && Class(h) != "Progman") { all.Add(s.ToString()); if (found == IntPtr.Zero && Same(s.ToString(), name)) found = h; } return true; }, IntPtr.Zero);
    if (found == IntPtr.Zero) { double top = .7; foreach (var p in Tops()) { double k = Math.Max(Like(p.Value, name), Exe(p.Key) == name.ToLowerInvariant() ? .9 : 0); if (k > top) { top = k; found = p.Key; } } }
    if (found == IntPtr.Zero) throw new Exception("нет такого окна. Открыты: " + string.Join("; ", all.ToArray()));
    return found;
  }
  static string Show(string name) {                           // показать окно по названию поверх остальных; печатает человек по-прежнему в своём
    IntPtr found = ByName(name);
    if (IsIconic(found)) ShowWindow(found, 4);
    SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x13); SetWindowPos(found, new IntPtr(-2), 0, 0, 0, 0, 0x13); window = found; target = null; aw = IntPtr.Zero; return "window";
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetPropW(IntPtr h, string n);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RC r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref PT p);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RC r, int size);
  static string Look(string name) {                           // об окне игры: номер, процесс, класс, рамка и содержимое на экране, окно GLFW, программа. Окно не трогаем
    IntPtr h = ByName(name); uint pid; GetWindowThreadProcessId(h, out pid); if (IsIconic(h)) { ShowWindow(h, 4); SetWindowPos(h, new IntPtr(1), 0, 0, 0, 0, 0x13); Thread.Sleep(200); }       // свёрнутое не рисуется: разворачиваем позади всех
    RC w, c; if (DwmGetWindowAttribute(h, 9, out w, Marshal.SizeOf(typeof(RC))) != 0) GetWindowRect(h, out w); GetClientRect(h, out c); var p = new PT(); ClientToScreen(h, ref p);
    string exe = ""; try { exe = System.Diagnostics.Process.GetProcessById((int)pid).MainModule.FileName; } catch { }
    return string.Join(" ", new object[] { "look", (long)h, pid, Class(h).Replace(' ', '_'), w.l, w.t, w.r - w.l, w.b - w.t, p.x, p.y, c.r, c.b, (long)GetPropW(h, "GLFW"), Convert.ToBase64String(Encoding.UTF8.GetBytes(exe)) });
  }
  static string Hover(int x, int y) { IntPtr h = At(x, y); if (h == IntPtr.Zero) return "window"; var p = new PT { x = x, y = y }; ScreenToClient(h, ref p); Post(h, 0x200, 0, L(p.x, p.y)); return "window"; }

  // Человек сам нажимал? Смотрим только на время последнего ввода и на то, сдвинулся ли курсор: какие клавиши — не узнаём
  static void Watch() {
    var l = new LII { size = 8 }; GetLastInputInfo(ref l); uint was = l.time; PT p; GetCursorPos(out p); int said = 0, saidK = 0, his = 0, hisAt = 0;
    while (true) {
      Thread.Sleep(60); GetLastInputInfo(ref l); PT q; GetCursorPos(out q); int now = Environment.TickCount;
      if ((keys.Count > 0 || buttons.Count > 0) && now > keepTill) { keepTill = int.MaxValue; LetGo(); }
      if (real) {                                             // играем его мышью: два его движения подряд после нашего последнего ввода — отдаём. Первую секунду не смотрим: рука ещё убирается с кнопки «Играть»
        if (l.time != was && now > grace && unchecked((int)l.time - lastOurs) > 40) { if (now - hisAt > 500) his = 0; his++; hisAt = now; if (his >= 2 && !taken) { taken = true; his = 0; LetGo(); real = playing = false; gw = IntPtr.Zero; Say("u take"); } }
      } else if (l.time != was) { bool m = q.x != p.x || q.y != p.y; if (m && now - said > 1500) { said = now; Say("u mouse"); } else if (!m && now - saidK > 1500) { saidK = now; Say("u keys"); } }
      was = l.time; p = q;
    }
  }
  static string S(string b) { return b == "-" ? "" : Encoding.UTF8.GetString(Convert.FromBase64String(b)).Replace("\r\n", "\n"); }
  static void Aware() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { SetProcessDPIAware(); } }
  // Работа агента уступает программам человека. В игре — наоборот: ход по времени опаздывать не должен
  static void Calm(bool on) { try { using (var p = System.Diagnostics.Process.GetCurrentProcess()) p.PriorityClass = on ? System.Diagnostics.ProcessPriorityClass.BelowNormal : System.Diagnostics.ProcessPriorityClass.Normal; } catch { } }
  public static void Init() { Aware(); Calm(true); var t = new Thread(() => { Aware(); Watch(); }); t.IsBackground = true; t.Start(); }
  public static string Run(string line) {
    if (line == "v") return View(); if (aw != IntPtr.Zero && !IsWindow(aw)) { aw = window = IntPtr.Zero; target = null; if (line != "r" && line[0] != 'o' && line[0] != 'a' && line[0] != 's') throw new Exception("твоё окно закрылось"); }
    IntPtr front = GetForegroundWindow(); string how; if (line != "r") Guard(true);
    try { how = Do(line); } finally { if (line[0] != 'h' && line[0] != 'i') dirty = true; if (line != "r") GiveBack(front, line[0] == 'o' ? 400 : 120, true); Guard(false); }
    return how;
  }
  static string Do(string line) {
    var a = line.Split(' '); Func<int, int> N = i => int.Parse(a[i]);
    switch (a[0]) {
      case "c": return Click(a[1] == "-" ? int.MinValue : N(1), a[2] == "-" ? int.MinValue : N(2), a[3], N(4), S(a[5]));
      case "a": return Work(S(a[1]));
      case "m": return Many(a[1], N(2), a[3].Split(';'));
      case "g": return Drag(N(1), N(2), N(3), N(4));
      case "w": return Wheel(N(1), N(2), N(3), N(4));
      case "t": return Type(S(a[1]));
      case "k": return Keys(Array.ConvertAll(a[1].Split(','), int.Parse));
      case "h": return Hover(N(1), N(2));
      case "i": return Look(S(a[1]));
      case "s": return Show(S(a[1]));
      case "o": return Open(S(a[1]));
      case "r": Rest(); Reveal(); target = null; window = IntPtr.Zero; return "";
    }
    throw new Exception("?");
  }
}
'@
[BsInput]::Init()
[BsInput]::Say('ready')
while ($null -ne ($l = [Console]::In.ReadLine())) { [BsInput]::Take($l) }
[BsInput]::Bye()
`;

class Input {
  constructor(dir, onUser = () => {}) { this.dir = dir; this.onUser = onUser; this.p = null; this.waiting = []; }
  start() {
    if (this.p) return this.ready;
    fs.mkdirSync(this.dir, { recursive: true });
    const f = path.join(this.dir, 'input.ps1');
    fs.writeFileSync(f, '\ufeff' + SCRIPT);                              // с BOM: PowerShell 5.1 без него читает кириллицу неверно
    const p = this.p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', err = '';
    this.ready = new Promise((res, rej) => { this.waiting = [{ res, rej }]; });
    p.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (l.startsWith('u ')) { this.onUser(l.slice(2)); continue; }
        const w = this.waiting.shift();
        if (w) l.startsWith('err') ? w.rej(new Error(Buffer.from(l.slice(4), 'base64').toString('utf8'))) : w.res(l.slice(3));
      }
    });
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.stdin.on('error', () => {});
    const end = () => { if (this.p !== p) return; this.p = null; this.waiting.splice(0).forEach(w => w.rej(new Error('ввод не запустился: ' + (err.trim().split('\n')[0] || 'PowerShell закрыт')))); };
    p.on('exit', end); p.on('error', end);
    return this.ready;
  }
  async run(lines) {
    await this.start();
    return Promise.all(lines.map(l => new Promise((res, rej) => { this.waiting.push({ res, rej }); this.p.stdin.write(l + '\n'); })));
  }
  cancel() { if (this.p) this.p.stdin.write('x\n'); }                     // прервать игру посередине и отпустить всё зажатое
  // Закрываем вход, а не процесс: он сам отпустит зажатые клавиши. Не успел — тогда уже процесс
  stop() { const p = this.p; this.p = null; if (p) { this.waiting.splice(0).forEach(w => w.rej(new Error('остановлено'))); p.stdin.end(); const t = setTimeout(() => p.kill(), 1500); p.on('exit', () => clearTimeout(t)); } }
}

module.exports = { Input };
