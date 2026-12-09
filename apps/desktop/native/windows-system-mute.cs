// TraceMate Windows system microphone mute reader (Task 2.13.2).
//
// Built at desktop build time with the C# 5 compiler that ships with the
// .NET Framework 4.8 in Windows 10 and 11. It reads Core Audio endpoint
// properties only: it never opens an audio client or capture stream, and it
// never changes a setting.
//
// Usage: tracemate-windows-mute.exe console|communications
//
// The single argument selects the default capture role Chromium resolves for
// its "default" (eConsole) or "communications" (eCommunications) alias. Each
// 'r' byte on stdin produces one allowlisted line on stdout. EOF ends the
// helper. Any other byte ends it with exit code 1.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace TraceMate.WindowsSystemMute
{
    internal enum EDataFlow
    {
        Render = 0,
        Capture = 1,
        All = 2,
    }

    internal enum ERole
    {
        Console = 0,
        Multimedia = 1,
        Communications = 2,
    }

    [ComImport]
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        [PreserveSig]
        int EnumAudioEndpoints(EDataFlow dataFlow, uint stateMask, out IntPtr devices);

        [PreserveSig]
        int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice device);

        [PreserveSig]
        int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);

        [PreserveSig]
        int RegisterEndpointNotificationCallback(IMMNotificationClient client);

        [PreserveSig]
        int UnregisterEndpointNotificationCallback(IMMNotificationClient client);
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

        [PreserveSig]
        int OpenPropertyStore(uint access, out IntPtr properties);

        [PreserveSig]
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);

        [PreserveSig]
        int GetState(out uint state);
    }

    // Only GetMute and GetMasterVolumeLevelScalar are called. The remaining
    // members keep the vtable order of endpointvolume.h.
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
    [Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMNotificationClient
    {
        void OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string id, uint state);
        void OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string id);
        void OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string id);
        void OnDefaultDeviceChanged(
            EDataFlow flow,
            ERole role,
            [MarshalAs(UnmanagedType.LPWStr)] string id);
        void OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string id, PropertyKey key);
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct PropertyKey
    {
        public Guid FormatId;
        public uint PropertyId;
    }

    [ComImport]
    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumerator
    {
    }

    // Core Audio calls these on its own threads. They only raise flags. The
    // next reading reports the change and main ends the binding.
    [ComVisible(true)]
    internal sealed class RouteWatcher : IMMNotificationClient
    {
        private readonly ERole role;
        private readonly string boundId;
        private int changed;
        private int unavailable;

        public RouteWatcher(ERole role, string boundId)
        {
            this.role = role;
            this.boundId = boundId;
        }

        public bool Changed
        {
            get { return Volatile.Read(ref changed) != 0; }
        }

        public bool Unavailable
        {
            get { return Volatile.Read(ref unavailable) != 0; }
        }

        public void OnDeviceStateChanged(string id, uint state)
        {
            if (IsBound(id) && state != Program.DeviceStateActive)
            {
                Volatile.Write(ref unavailable, 1);
            }
        }

        public void OnDeviceAdded(string id)
        {
        }

        public void OnDeviceRemoved(string id)
        {
            if (IsBound(id)) Volatile.Write(ref unavailable, 1);
        }

        public void OnDefaultDeviceChanged(EDataFlow flow, ERole changedRole, string id)
        {
            // Any capture default change for the bound role ends the binding,
            // including a switch away and back between two readings.
            if (flow == EDataFlow.Capture && changedRole == role)
            {
                Volatile.Write(ref changed, 1);
            }
        }

        public void OnPropertyValueChanged(string id, PropertyKey key)
        {
        }

        private bool IsBound(string id)
        {
            return id != null && string.Equals(id, boundId, StringComparison.OrdinalIgnoreCase);
        }
    }

    internal static class Program
    {
        internal const uint DeviceStateActive = 0x1;
        private const uint ClsctxAll = 0x17;
        private static Guid endpointVolumeId = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");

        private static IMMDeviceEnumerator enumerator;
        private static IMMDevice device;
        private static IAudioEndpointVolume volume;
        private static RouteWatcher watcher;
        private static ERole role;
        private static string boundId;

        private static int Main(string[] args)
        {
            if (args.Length != 1) return 2;
            if (args[0] == "console")
            {
                role = ERole.Console;
            }
            else if (args[0] == "communications")
            {
                role = ERole.Communications;
            }
            else
            {
                return 2;
            }

            bool bound;
            try
            {
                bound = Bind();
            }
            catch (Exception)
            {
                bound = false;
            }

            Stream input = Console.OpenStandardInput();
            Stream output = Console.OpenStandardOutput();
            while (true)
            {
                int request = input.ReadByte();
                if (request == -1) break;
                if (request != 'r') return 1;
                string reply;
                try
                {
                    reply = bound ? Observe() : "device-unavailable";
                }
                catch (Exception)
                {
                    // Never forward platform error text. Main maps this code.
                    reply = "read-failed";
                }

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

            if (watcher != null) enumerator.UnregisterEndpointNotificationCallback(watcher);
            return 0;
        }

        // Bind to the endpoint the role resolves to now. Never rebind: Chromium
        // opened its stream on this endpoint and keeps using it after a change.
        private static bool Bind()
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            if (enumerator.GetDefaultAudioEndpoint(EDataFlow.Capture, role, out device) != 0 ||
                device == null)
            {
                return false;
            }

            if (device.GetId(out boundId) != 0 || string.IsNullOrEmpty(boundId)) return false;
            watcher = new RouteWatcher(role, boundId);
            if (enumerator.RegisterEndpointNotificationCallback(watcher) != 0)
            {
                watcher = null;
                return false;
            }

            object endpoint;
            if (device.Activate(ref endpointVolumeId, ClsctxAll, IntPtr.Zero, out endpoint) == 0)
            {
                volume = endpoint as IAudioEndpointVolume;
            }

            return true;
        }

        private static string RouteState()
        {
            if (watcher.Unavailable) return "device-unavailable";
            uint state;
            if (device.GetState(out state) != 0 || state != DeviceStateActive)
            {
                return "device-unavailable";
            }

            IMMDevice current;
            if (enumerator.GetDefaultAudioEndpoint(EDataFlow.Capture, role, out current) != 0 ||
                current == null)
            {
                return "device-unavailable";
            }

            string currentId;
            bool same = current.GetId(out currentId) == 0 &&
                        string.Equals(currentId, boundId, StringComparison.OrdinalIgnoreCase);
            Marshal.ReleaseComObject(current);
            if (!same || watcher.Changed) return "device-changed";
            return null;
        }

        private static string Observe()
        {
            string route = RouteState();
            if (route != null) return route;
            if (volume == null) return "unsupported";

            bool muted;
            float level;
            string reading;
            if (volume.GetMute(out muted) != 0)
            {
                reading = "read-failed";
            }
            else if (muted)
            {
                reading = "muted";
            }
            else if (volume.GetMasterVolumeLevelScalar(out level) != 0 ||
                     float.IsNaN(level) || level < 0f || level > 1f)
            {
                reading = "read-failed";
            }
            else
            {
                reading = level == 0f ? "volume-zero" : "unmuted";
            }

            // Check again in case the route changed during the read.
            route = RouteState();
            return route ?? reading;
        }
    }
}
