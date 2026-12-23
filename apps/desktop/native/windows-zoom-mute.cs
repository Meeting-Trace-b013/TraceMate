// TraceMate Windows Zoom Desktop mute reader (FR-023, development only).
//
// Built by the desktop dev server only with TRACEMATE_DEV_ZOOM_MSAA=1, using the
// C# 5 compiler that ships with the .NET Framework 4.8 in Windows 10 and 11. It
// reads the accessible name of the microphone button in Zoom's own meeting
// toolbar through Microsoft Active Accessibility. It never performs an action,
// sets focus or sends input, and it never reads video tiles, participant names
// or meeting titles. ADR 002.
//
// Each 'r' byte on stdin produces one allowlisted line on stdout. EOF ends the
// helper. Any other byte ends it with exit code 1. The first request answers
// "starting" at once and binds in the background: a cold .NET start can take
// seconds, and main discards a known reading older than 300 ms.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using Accessibility;

namespace TraceMate.WindowsZoomMute
{
    // A push button that Zoom currently shows in the meeting toolbar row.
    internal struct ToolbarButton
    {
        public string Name;
        public int State;

        public ToolbarButton(string name, int state)
        {
            Name = name;
            State = state;
        }
    }

    // The live-verified selector and labels. Pure, so the native test can run it.
    internal static class Selector
    {
        internal const int RolePushButton = 43;
        internal const int StateUnavailable = 0x1;
        internal const int StateInvisible = 0x8000;
        internal const string MeetingWindowClass = "ConfMultiTabContentWndClass";
        internal const string MinimizedWindowClass = "ZPFloatVideoWndClass";
        // Shown while the participant shares a screen.
        internal const string SharingWindowClass = "ZPFloatToolbarClass";
        internal const string ToolbarClass = "ZPControlPanelClass";

        // The toolbar row sits at this depth below the panel's client object.
        internal const int ToolbarRowDepth = 4;
        internal const string SignerName = "Zoom Communications, Inc.";

        // Zoom Workplace 7.2.5 (51704) on Windows 10, English UI. The rest of
        // the name carries the shortcut and settings such as noise removal.
        internal static string StateForName(string name)
        {
            if (name == null) return null;
            if (name.StartsWith("Unmute, currently muted,", StringComparison.Ordinal)) return "muted";
            if (name.StartsWith("Mute, currently unmuted,", StringComparison.Ordinal)) return "unmuted";
            if (name == "Join audio") return "disconnected";
            return null;
        }

        // Decides a reading from every visible push button of the toolbar row.
        internal static string ForButtons(IList<ToolbarButton> buttons)
        {
            if (buttons.Count == 0) return "missing-control";
            string state = null;
            int flags = 0;
            int matches = 0;
            foreach (ToolbarButton button in buttons)
            {
                string reading = StateForName(button.Name);
                if (reading == null) continue;
                matches++;
                state = reading;
                flags = button.State;
            }

            if (matches > 1) return "ambiguous";
            if (matches == 0) return "unrecognized";
            return (flags & StateUnavailable) != 0 ? "read-failed" : state;
        }

        // Before binding. Null means bind the single meeting window.
        internal static string Unbound(int meetingWindows, bool minimizedWindow, bool zoomRunning)
        {
            if (meetingWindows > 1) return "ambiguous";
            if (meetingWindows == 1) return null;
            if (minimizedWindow) return "minimized";
            return zoomRunning ? "missing-window" : "app-closed";
        }

        // After binding. Null means read the bound window's toolbar. Zoom hides
        // the meeting window and shows a floating video window when minimized.
        internal static string Bound(
            bool processExited,
            int otherMeetingWindows,
            bool boundAlive,
            bool boundVisible,
            bool boundIconic,
            bool minimizedWindow)
        {
            if (processExited) return "app-terminated";
            if (otherMeetingWindows > 0) return boundAlive && boundVisible ? "ambiguous" : "binding-changed";
            if (!boundAlive) return "missing-window";
            if (boundIconic) return "minimized";
            if (!boundVisible) return minimizedWindow ? "minimized" : "missing-window";
            return null;
        }
    }

    internal static class Native
    {
        internal delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        internal static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);

        [DllImport("user32.dll")]
        internal static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

        [StructLayout(LayoutKind.Sequential)]
        internal struct GuiThreadInfo
        {
            public int Size;
            public uint Flags;
            public IntPtr Active;
            public IntPtr Focus;
            public IntPtr Capture;
            public IntPtr MenuOwner;
            public IntPtr MoveSize;
            public IntPtr Caret;
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("user32.dll")]
        internal static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);

        [DllImport("user32.dll")]
        internal static extern bool IsWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        internal static extern bool IsWindowVisible(IntPtr hwnd);

        [DllImport("user32.dll")]
        internal static extern bool IsIconic(IntPtr hwnd);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);

        [DllImport("kernel32.dll")]
        internal static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        internal static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint size);

        [DllImport("kernel32.dll")]
        internal static extern bool GetProcessTimes(
            IntPtr process, out long creation, out long exit, out long kernel, out long user);

        [DllImport("kernel32.dll")]
        internal static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        [DllImport("oleacc.dll")]
        internal static extern int AccessibleObjectFromWindow(
            IntPtr hwnd, uint objectId, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object accessible);

        [DllImport("oleacc.dll")]
        internal static extern int AccessibleChildren(
            IAccessible container, int start, int count, [Out] object[] children, out int obtained);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct TrustFileInfo
        {
            public uint Size;
            public string Path;
            public IntPtr File;
            public IntPtr KnownSubject;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct TrustData
        {
            public uint Size;
            public IntPtr PolicyCallbackData;
            public IntPtr SipClientData;
            public uint UiChoice;
            public uint RevocationChecks;
            public uint UnionChoice;
            public IntPtr File;
            public uint StateAction;
            public IntPtr StateData;
            public IntPtr UrlReference;
            public uint ProviderFlags;
            public uint UiContext;
            public IntPtr SignatureSettings;
        }

        [DllImport("wintrust.dll", CharSet = CharSet.Unicode)]
        internal static extern int WinVerifyTrust(IntPtr hwnd, ref Guid action, ref TrustData data);
    }

    internal static class Program
    {
        private const uint ProcessQueryLimited = 0x1000;
        private const uint Synchronize = 0x100000;
        private const uint WaitObject0 = 0;
        private const uint GuiInMoveSize = 0x2;
        private const uint ObjectIdClient = 0xFFFFFFFC;
        private const int ChildIdSelf = 0;
        private const int NodeBudget = 64;
        private const int ReadBudgetMs = 120;
        private static Guid accessibleId = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
        private static Guid verifyV2 = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");

        // The bound meeting. Holding the process handle keeps its PID from being
        // reused, so the PID and the handle identify the same process for the run.
        private static IntPtr boundProcess;
        private static uint boundPid;
        private static volatile IntPtr boundWindow;
        private static uint rejectedPid;
        private static long rejectedCreation;

        // One worker thread owns every accessibility object and the binding.
        private static readonly object gate = new object();
        private static int requested;
        private static int completed;
        private static string completedReply;

        private static int Main(string[] args)
        {
            if (args.Length != 0) return 2;
            Thread worker = new Thread(Work);
            worker.IsBackground = true;
            worker.Start();

            Stream input = Console.OpenStandardInput();
            Stream output = Console.OpenStandardOutput();
            bool first = true;
            while (true)
            {
                int request = input.ReadByte();
                if (request == -1) return 0;
                if (request != 'r') return 1;
                string reply = first ? Start() : Request(ReadBudgetMs);
                first = false;
                byte[] bytes = Encoding.ASCII.GetBytes(reply + "\n");
                try
                {
                    output.Write(bytes, 0, bytes.Length);
                    output.Flush();
                }
                catch (IOException)
                {
                    return 1;
                }
            }
        }

        // Starts the first read, which binds and verifies Zoom, without waiting.
        private static string Start()
        {
            lock (gate)
            {
                requested++;
                Monitor.PulseAll(gate);
            }
            return "starting";
        }

        // Whether the user is dragging or resizing a window of Zoom's meeting thread.
        // Windows answers this itself, so it works while Zoom is too busy to reply.
        private static string Unanswered()
        {
            IntPtr window = boundWindow;
            if (window == IntPtr.Zero) return "read-failed";
            uint pid;
            uint thread = Native.GetWindowThreadProcessId(window, out pid);
            Native.GuiThreadInfo info = new Native.GuiThreadInfo();
            info.Size = Marshal.SizeOf(typeof(Native.GuiThreadInfo));
            return thread != 0 && Native.GetGUIThreadInfo(thread, ref info) && (info.Flags & GuiInMoveSize) != 0
                ? "moving"
                : "read-failed";
        }

        // A slow or hung Zoom reply never blocks the pipe past the budget. A
        // request made while the last read is still running fails at once.
        private static string Request(int budgetMs)
        {
            lock (gate)
            {
                if (requested != completed) return Unanswered();
                requested++;
                Monitor.PulseAll(gate);
                DateTime deadline = DateTime.UtcNow.AddMilliseconds(budgetMs);
                while (completed != requested)
                {
                    int remaining = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
                    if (remaining <= 0 || !Monitor.Wait(gate, remaining)) break;
                }
                return completed == requested ? completedReply : Unanswered();
            }
        }

        private static void Work()
        {
            while (true)
            {
                int id;
                lock (gate)
                {
                    while (requested == completed) Monitor.Wait(gate);
                    id = requested;
                }

                string reply;
                try
                {
                    reply = Observe();
                }
                catch (Exception)
                {
                    // Never forward platform error text. Main maps this code.
                    reply = "read-failed";
                }

                lock (gate)
                {
                    completed = id;
                    completedReply = reply;
                    Monitor.PulseAll(gate);
                }
            }
        }

        private static string ClassOf(IntPtr hwnd)
        {
            StringBuilder name = new StringBuilder(64);
            return Native.GetClassName(hwnd, name, name.Capacity) > 0 ? name.ToString() : "";
        }

        private static uint OwnerOf(IntPtr hwnd)
        {
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            return pid;
        }

        private static string ImagePath(IntPtr process)
        {
            StringBuilder path = new StringBuilder(1024);
            uint size = (uint)path.Capacity;
            return Native.QueryFullProcessImageName(process, 0, path, ref size) ? path.ToString(0, (int)size) : null;
        }

        private static bool IsZoomImage(string path)
        {
            return path != null && string.Equals(Path.GetFileName(path), "Zoom.exe", StringComparison.OrdinalIgnoreCase);
        }

        // Whether a process runs Zoom.exe, cached for one reading.
        private static bool IsZoomProcess(uint pid, Dictionary<uint, bool> cache)
        {
            bool zoom;
            if (cache.TryGetValue(pid, out zoom)) return zoom;
            IntPtr process = Native.OpenProcess(ProcessQueryLimited, false, pid);
            zoom = process != IntPtr.Zero && IsZoomImage(ImagePath(process));
            if (process != IntPtr.Zero) Native.CloseHandle(process);
            cache[pid] = zoom;
            return zoom;
        }

        // Visible top-level windows of one class that Zoom.exe processes own.
        private static List<IntPtr> ZoomWindows(string className, Dictionary<uint, bool> cache)
        {
            List<IntPtr> windows = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (Native.IsWindowVisible(hwnd) && ClassOf(hwnd) == className && IsZoomProcess(OwnerOf(hwnd), cache))
                {
                    windows.Add(hwnd);
                }
                return true;
            }, IntPtr.Zero);
            return windows;
        }

        // The hidden meeting window of a process whose floating window is showing.
        // Zoom also keeps a hidden window of the same class without a toolbar.
        private static List<IntPtr> HiddenMeetings(List<IntPtr> floating)
        {
            List<IntPtr> windows = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!Native.IsWindowVisible(hwnd) && ClassOf(hwnd) == Selector.MeetingWindowClass &&
                    OwnsVisible(floating, OwnerOf(hwnd)) && Toolbars(hwnd).Count > 0)
                {
                    windows.Add(hwnd);
                }
                return true;
            }, IntPtr.Zero);
            return windows;
        }

        private static List<IntPtr> Toolbars(IntPtr window)
        {
            List<IntPtr> panels = new List<IntPtr>();
            Native.EnumChildWindows(window, delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (ClassOf(hwnd) == Selector.ToolbarClass) panels.Add(hwnd);
                return true;
            }, IntPtr.Zero);
            return panels;
        }

        private static bool OwnsVisible(List<IntPtr> windows, uint pid)
        {
            foreach (IntPtr hwnd in windows)
            {
                if (OwnerOf(hwnd) == pid) return true;
            }
            return false;
        }

        private static bool ZoomRunning()
        {
            System.Diagnostics.Process[] processes = System.Diagnostics.Process.GetProcessesByName("Zoom");
            foreach (System.Diagnostics.Process process in processes) process.Dispose();
            return processes.Length > 0;
        }

        private static bool Exited(IntPtr process)
        {
            return Native.WaitForSingleObject(process, 0) == WaitObject0;
        }

        // A valid Authenticode signature by Zoom, without network revocation checks.
        private static bool SignedByZoom(string path)
        {
            Native.TrustFileInfo file = new Native.TrustFileInfo();
            file.Size = (uint)Marshal.SizeOf(typeof(Native.TrustFileInfo));
            file.Path = path;
            IntPtr filePointer = Marshal.AllocHGlobal((int)file.Size);
            Marshal.StructureToPtr(file, filePointer, false);
            Native.TrustData data = new Native.TrustData();
            data.Size = (uint)Marshal.SizeOf(typeof(Native.TrustData));
            data.UiChoice = 2; // WTD_UI_NONE
            data.RevocationChecks = 0; // WTD_REVOKE_NONE
            data.UnionChoice = 1; // WTD_CHOICE_FILE
            data.File = filePointer;
            data.StateAction = 1; // WTD_STATEACTION_VERIFY
            data.ProviderFlags = 0x1000 | 0x10; // cache-only URL retrieval, no revocation check
            int result;
            try
            {
                result = Native.WinVerifyTrust(IntPtr.Zero, ref verifyV2, ref data);
                data.StateAction = 2; // WTD_STATEACTION_CLOSE
                Native.WinVerifyTrust(IntPtr.Zero, ref verifyV2, ref data);
            }
            finally
            {
                Marshal.DestroyStructure(filePointer, typeof(Native.TrustFileInfo));
                Marshal.FreeHGlobal(filePointer);
            }
            if (result != 0) return false;

            X509Certificate2 signer = new X509Certificate2(X509Certificate.CreateFromSignedFile(path));
            try
            {
                return signer.GetNameInfo(X509NameType.SimpleName, false) == Selector.SignerName;
            }
            finally
            {
                signer.Reset();
            }
        }

        // Binds the single meeting window and its verified Zoom process.
        private static string Bind(IntPtr window)
        {
            uint pid = OwnerOf(window);
            IntPtr process = Native.OpenProcess(ProcessQueryLimited | Synchronize, false, pid);
            if (process == IntPtr.Zero) return "read-failed";
            bool keep = false;
            try
            {
                long creation, exit, kernel, user;
                if (!Native.GetProcessTimes(process, out creation, out exit, out kernel, out user)) return "read-failed";
                if (pid == rejectedPid && creation == rejectedCreation) return "untrusted-app";
                string path = ImagePath(process);
                if (!IsZoomImage(path)) return "read-failed";
                if (!SignedByZoom(path))
                {
                    rejectedPid = pid;
                    rejectedCreation = creation;
                    return "untrusted-app";
                }

                // The signature check must apply to the process that owns the window.
                if (Exited(process) || OwnerOf(window) != pid || !Native.IsWindow(window)) return "read-failed";
                boundProcess = process;
                boundPid = pid;
                boundWindow = window;
                keep = true;
                return null;
            }
            finally
            {
                if (!keep) Native.CloseHandle(process);
            }
        }

        private static string Observe()
        {
            Dictionary<uint, bool> cache = new Dictionary<uint, bool>();
            List<IntPtr> meetings = ZoomWindows(Selector.MeetingWindowClass, cache);
            List<IntPtr> minimized = ZoomWindows(Selector.MinimizedWindowClass, cache);
            minimized.AddRange(ZoomWindows(Selector.SharingWindowClass, cache));
            bool hidden = false;

            if (boundProcess == IntPtr.Zero)
            {
                string unbound = Selector.Unbound(
                    meetings.Count, minimized.Count > 0, meetings.Count == 0 && minimized.Count == 0 && ZoomRunning());
                if (unbound == "minimized")
                {
                    meetings = HiddenMeetings(minimized);
                    if (meetings.Count != 1) return meetings.Count == 0 ? unbound : "ambiguous";
                    hidden = true;
                }
                else if (unbound != null) return unbound;
                string failure = Bind(meetings[0]);
                if (failure != null) return failure;
            }
            else
            {
                bool alive = Native.IsWindow(boundWindow) && OwnerOf(boundWindow) == boundPid &&
                             ClassOf(boundWindow) == Selector.MeetingWindowClass;
                int others = 0;
                foreach (IntPtr hwnd in meetings)
                {
                    if (hwnd != boundWindow) others++;
                }
                string bound = Selector.Bound(
                    Exited(boundProcess),
                    others,
                    alive,
                    alive && Native.IsWindowVisible(boundWindow),
                    alive && Native.IsIconic(boundWindow),
                    OwnsVisible(minimized, boundPid));
                // Zoom keeps the hidden toolbar's names current. Read them only while
                // its floating window shows that the meeting is still running.
                hidden = bound == "minimized" && OwnsVisible(minimized, boundPid);
                if (bound != null && !hidden) return bound;
            }

            string reading = ReadToolbar(boundWindow, hidden);
            // Discard a reading taken while the bound process was exiting.
            return Exited(boundProcess) ? "app-terminated" : reading;
        }

        private static string ReadToolbar(IntPtr window, bool hidden)
        {
            List<IntPtr> panels = Toolbars(window);
            if (panels.Count > 1) return "ambiguous";
            if (panels.Count == 0 || (!hidden && !Native.IsWindowVisible(panels[0]))) return "missing-control";

            object root;
            if (Native.AccessibleObjectFromWindow(panels[0], ObjectIdClient, ref accessibleId, out root) != 0)
            {
                return "read-failed";
            }

            List<object> held = new List<object>();
            try
            {
                IAccessible client = root as IAccessible;
                if (client == null) return "read-failed";
                held.Add(client);
                List<ToolbarButton> buttons = new List<ToolbarButton>();
                int budget = NodeBudget;
                if (!Collect(client, 1, buttons, held, ref budget)) return "read-failed";
                return Selector.ForButtons(buttons);
            }
            finally
            {
                foreach (object item in held)
                {
                    if (Marshal.IsComObject(item)) Marshal.ReleaseComObject(item);
                }
            }
        }

        // Collects the visible push buttons of the toolbar row. A partial read
        // could hide a second match, so it fails instead of guessing.
        private static bool Collect(IAccessible node, int depth, List<ToolbarButton> buttons, List<object> held, ref int budget)
        {
            if (--budget < 0) return false;
            if (depth == Selector.ToolbarRowDepth)
            {
                AddButton(node, ChildIdSelf, buttons);
                return true;
            }

            int count = node.accChildCount;
            if (count < 0 || count > NodeBudget) return false;
            if (count == 0) return true;
            object[] children = new object[count];
            int obtained;
            if (Native.AccessibleChildren(node, 0, count, children, out obtained) != 0 || obtained != count) return false;
            foreach (object child in children)
            {
                IAccessible element = child as IAccessible;
                if (element != null)
                {
                    held.Add(element);
                    if (!Collect(element, depth + 1, buttons, held, ref budget)) return false;
                }
                else if (child is int)
                {
                    // A simple element is read through its parent with its child ID.
                    if (--budget < 0) return false;
                    if (depth + 1 == Selector.ToolbarRowDepth) AddButton(node, (int)child, buttons);
                }
                else
                {
                    return false;
                }
            }
            return true;
        }

        private static void AddButton(IAccessible node, int childId, List<ToolbarButton> buttons)
        {
            object role = node.get_accRole(childId);
            if (!(role is int) || (int)role != Selector.RolePushButton) return;
            object state = node.get_accState(childId);
            if (!(state is int)) throw new InvalidOperationException();
            int flags = (int)state;
            if ((flags & Selector.StateInvisible) != 0) return;
            buttons.Add(new ToolbarButton(node.get_accName(childId), flags));
        }
    }
}
