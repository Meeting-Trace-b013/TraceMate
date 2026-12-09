// Manual acceptance tool for Task 2.13.2. This file is never built into
// TraceMate. It reads, and on request changes, the mute flag or master volume
// of the default capture endpoint for the console or communications role.
//
// Usage: windows-input-mute.exe [console|communications] [mute|unmute|volume <0..1>|watch]
//
// Every line starts with the UTC time. watch prints a line whenever the mute
// flag or volume changes, from any source, until Ctrl+C. Compare these times
// with occurred_at in the recording journal to measure pause and resume.
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

namespace TraceMate.WindowsInputMuteCheck
{
    [ComImport]
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [ComImport]
    [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        [PreserveSig]
        int Activate(
            ref Guid iid,
            uint clsContext,
            IntPtr activationParams,
            [MarshalAs(UnmanagedType.IUnknown)] out object endpoint);
    }

    [ComImport]
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int GetChannelCount(out uint count);
        [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid context);
        [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
        [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
        [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
        [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDb);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }

    [ComImport]
    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumerator
    {
    }

    internal static class Program
    {
        private static int Fail(string message)
        {
            Console.Error.WriteLine(message);
            return 1;
        }

        private static int Main(string[] args)
        {
            int index = 0;
            int role = 0;
            if (args.Length > 0 && (args[0] == "console" || args[0] == "communications"))
            {
                role = args[0] == "console" ? 0 : 2;
                index = 1;
            }

            string action = args.Length > index ? args[index] : null;
            float requestedVolume = -1f;
            bool valid = args.Length == index ||
                         (args.Length == index + 1 &&
                          (action == "mute" || action == "unmute" || action == "watch")) ||
                         (args.Length == index + 2 && action == "volume" &&
                          float.TryParse(args[index + 1], NumberStyles.Float,
                              CultureInfo.InvariantCulture, out requestedVolume) &&
                          requestedVolume >= 0f && requestedVolume <= 1f);
            if (!valid)
            {
                return Fail("Usage: windows-input-mute [console|communications] [mute|unmute|volume <0..1>|watch]");
            }

            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            IMMDevice device;
            if (enumerator.GetDefaultAudioEndpoint(1, role, out device) != 0 || device == null)
            {
                return Fail("The Windows default capture endpoint is unavailable.");
            }

            Guid iid = typeof(IAudioEndpointVolume).GUID;
            object endpoint;
            if (device.Activate(ref iid, 0x17, IntPtr.Zero, out endpoint) != 0)
            {
                return Fail("This endpoint has no IAudioEndpointVolume.");
            }

            var volume = (IAudioEndpointVolume)endpoint;
            Guid context = Guid.Empty;
            if (action == "mute" || action == "unmute")
            {
                if (volume.SetMute(action == "mute", ref context) < 0)
                {
                    return Fail("Core Audio refused the requested mute state.");
                }
            }
            else if (action == "volume")
            {
                if (volume.SetMasterVolumeLevelScalar(requestedVolume, ref context) < 0)
                {
                    return Fail("Core Audio refused the requested volume.");
                }
            }

            if (action != "watch")
            {
                Console.WriteLine(Stamp() + " " + Describe(volume));
                return 0;
            }

            string previous = null;
            while (true)
            {
                string current = Describe(volume);
                if (current != previous)
                {
                    Console.WriteLine(Stamp() + " " + current);
                    previous = current;
                }

                Thread.Sleep(5);
            }
        }

        private static string Stamp()
        {
            return DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
        }

        private static string Describe(IAudioEndpointVolume volume)
        {
            bool muted;
            float level;
            string muteText = volume.GetMute(out muted) == 0 ? (muted ? "1" : "0") : "unavailable";
            string volumeText = volume.GetMasterVolumeLevelScalar(out level) == 0
                ? level.ToString("0.####", CultureInfo.InvariantCulture)
                : "unavailable";
            return "mute=" + muteText + " volume=" + volumeText;
        }
    }
}
