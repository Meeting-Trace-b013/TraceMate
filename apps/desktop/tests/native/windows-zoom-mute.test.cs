// Checks the Windows Zoom helper's live-verified labels and binding decisions.
// Compiled together with ../../native/windows-zoom-mute.cs and run with
// -main:TraceMate.WindowsZoomMute.SelectorTests. Exit code 0 means all passed.
using System;
using System.Collections.Generic;

namespace TraceMate.WindowsZoomMute
{
    internal static class SelectorTests
    {
        private static int failures;

        private static void Expect(string actual, string expected, string label)
        {
            if (actual == expected) return;
            failures++;
            Console.Error.WriteLine(
                "FAIL {0}: expected {1}, got {2}",
                label, expected ?? "<null>", actual ?? "<null>");
        }

        private static List<ToolbarButton> Row(params ToolbarButton[] buttons)
        {
            return new List<ToolbarButton>(buttons);
        }

        private static void Labels()
        {
            // The exact names read from Zoom Workplace 7.2.5 (51704) on Windows 10.
            Expect(Selector.StateForName(
                "Mute, currently unmuted, Alt+A, Noise removal is on. Mute my audio (Alt+A)"),
                "unmuted", "unmuted label");
            Expect(Selector.StateForName(
                "Unmute, currently muted, Alt+A, Unmute my audio (Alt+A). Or you can simply press and hold the Space bar to temporarily unmute. "),
                "muted", "muted label");
            Expect(Selector.StateForName("Join audio"), "disconnected", "join label");
            // The shortcut and the settings part may change without changing the state.
            Expect(Selector.StateForName("Mute, currently unmuted, Alt+M"), "unmuted", "other shortcut");

            string[] others =
            {
                "Mute All",
                "Unmute All",
                "Ask All to Unmute",
                "Mute my audio (Alt+A)",
                "Unmute my audio",
                "mute, currently unmuted,",
                "Mute, Currently Unmuted,",
                "Mute, currently unmuted",
                " Mute, currently unmuted,",
                "Unmute, currently unmuted,",
                "Join audio ",
                "Join Audio",
                "Join audio/video Audio and video are coming through your other devices.",
                "Companion mic , Unmute companion mic",
                "Listen , Unmute room listen",
                "Start my video, Alt+V",
                "\u0625\u0644\u063A\u0627\u0621 \u0643\u062A\u0645 \u0627\u0644\u0635\u0648\u062A",
                "",
                null,
            };
            foreach (string other in others)
            {
                Expect(Selector.StateForName(other), null, "not a self microphone label: " + (other ?? "<null>"));
            }
        }

        private static void Decisions()
        {
            ToolbarButton unmuted = new ToolbarButton("Mute, currently unmuted, Alt+A", 0);
            ToolbarButton muted = new ToolbarButton("Unmute, currently muted, Alt+A", 0);
            ToolbarButton video = new ToolbarButton("Start my video, Alt+V", 0);
            ToolbarButton companion = new ToolbarButton("Companion mic , Unmute companion mic", 0);

            Expect(Selector.ForButtons(Row()), "missing-control", "no visible buttons");
            Expect(Selector.ForButtons(Row(video, companion)), "unrecognized", "no microphone label");
            Expect(Selector.ForButtons(Row(unmuted, video, companion)), "unmuted", "unmuted button");
            Expect(Selector.ForButtons(Row(video, muted)), "muted", "muted button");
            Expect(Selector.ForButtons(Row(new ToolbarButton("Join audio", 0))), "disconnected", "join button");
            Expect(Selector.ForButtons(Row(unmuted, muted)), "ambiguous", "two microphone buttons");
            Expect(Selector.ForButtons(Row(unmuted, unmuted)), "ambiguous", "duplicate button");
            Expect(
                Selector.ForButtons(Row(new ToolbarButton(muted.Name, Selector.StateUnavailable))),
                "read-failed", "disabled button");
        }

        private static void Binding()
        {
            Expect(Selector.Unbound(0, false, false), "app-closed", "no Zoom");
            Expect(Selector.Unbound(0, false, true), "missing-window", "Zoom without a meeting");
            Expect(Selector.Unbound(0, true, true), "minimized", "floating video window only");
            Expect(Selector.Unbound(2, false, true), "ambiguous", "two meeting windows");
            Expect(Selector.Unbound(1, true, true), null, "one meeting window binds");

            // processExited, others, alive, visible, iconic, minimizedWindow
            Expect(Selector.Bound(true, 1, true, true, false, false), "app-terminated", "exit wins");
            Expect(Selector.Bound(false, 1, true, true, false, false), "ambiguous", "second visible window");
            Expect(Selector.Bound(false, 1, true, false, false, true), "binding-changed", "another window replaced it");
            Expect(Selector.Bound(false, 1, false, false, false, false), "binding-changed", "bound window gone");
            Expect(Selector.Bound(false, 0, false, false, false, false), "missing-window", "meeting window closed");
            Expect(Selector.Bound(false, 0, true, true, true, false), "minimized", "iconic window");
            Expect(Selector.Bound(false, 0, true, false, false, true), "minimized", "hidden with floating window");
            Expect(Selector.Bound(false, 0, true, false, false, false), "missing-window", "hidden window");
            Expect(Selector.Bound(false, 0, true, true, false, false), null, "read the bound window");
        }

        private static int Main()
        {
            Labels();
            Decisions();
            Binding();
            if (failures == 0) Console.WriteLine("ok");
            return failures == 0 ? 0 : 1;
        }
    }
}
