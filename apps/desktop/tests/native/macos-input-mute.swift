import CoreAudio
import Foundation

// Manual acceptance tool. This file is never built into TraceMate.
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func readProperty<T>(
    _ object: AudioObjectID, _ address: inout AudioObjectPropertyAddress, _ value: inout T
) -> Bool {
    var size = UInt32(MemoryLayout<T>.size)
    let status = withUnsafeMutableBytes(of: &value) { bytes in
        AudioObjectGetPropertyData(object, &address, 0, nil, &size, bytes.baseAddress!)
    }
    return status == noErr && size == UInt32(MemoryLayout<T>.size)
}

let action = CommandLine.arguments.dropFirst()
guard action.isEmpty || action.elementsEqual(["mute"]) || action.elementsEqual(["unmute"]) else {
    fail("Usage: macos-input-mute [mute|unmute]")
}
var selection = AudioObjectPropertyAddress(
    mSelector: kAudioHardwarePropertyDefaultInputDevice,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain
)
var device: AudioDeviceID = kAudioObjectUnknown
guard readProperty(AudioObjectID(kAudioObjectSystemObject), &selection, &device),
      device != kAudioObjectUnknown else {
    fail("The macOS default input is unavailable.")
}
var mute = AudioObjectPropertyAddress(
    mSelector: kAudioDevicePropertyMute,
    mScope: kAudioObjectPropertyScopeInput,
    mElement: kAudioObjectPropertyElementMain
)
var gain = AudioObjectPropertyAddress(
    mSelector: kAudioDevicePropertyVolumeScalar,
    mScope: kAudioObjectPropertyScopeInput,
    mElement: kAudioObjectPropertyElementMain
)
var muted: UInt32 = 0
var scalar: Float32 = 0
let muteAvailable = readProperty(device, &mute, &muted) && muted <= 1

if let command = action.first {
    var settable: DarwinBoolean = false
    guard muteAvailable, AudioObjectIsPropertySettable(device, &mute, &settable) == noErr,
          settable.boolValue else {
        fail("This input has no writable master mute control.")
    }
    let requested: UInt32 = command == "mute" ? 1 : 0
    var value = requested
    guard AudioObjectSetPropertyData(device, &mute, 0, nil, UInt32(MemoryLayout<UInt32>.size), &value) == noErr,
          readProperty(device, &mute, &muted), muted == requested else {
        fail("Core Audio did not confirm the requested mute state.")
    }
}

let muteText = muteAvailable ? String(muted) : "unavailable"
let gainText = readProperty(device, &gain, &scalar) ? String(scalar) : "unavailable"
print("mute=\(muteText) gain=\(gainText)")
