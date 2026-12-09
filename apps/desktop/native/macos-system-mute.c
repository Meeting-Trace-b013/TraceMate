#include <CoreAudio/CoreAudio.h>
#include <dispatch/dispatch.h>
#include <math.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>

static const AudioObjectID system_object = kAudioObjectSystemObject;
static const AudioObjectPropertyAddress default_input = {
    kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal,
    kAudioObjectPropertyElementMain};
static const AudioObjectPropertyAddress device_alive = {
    kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal,
    kAudioObjectPropertyElementMain};
static const AudioObjectPropertyAddress input_mute = {
    kAudioDevicePropertyMute, kAudioDevicePropertyScopeInput,
    kAudioObjectPropertyElementMain};
static const AudioObjectPropertyAddress input_gain = {
    kAudioDevicePropertyVolumeScalar, kAudioDevicePropertyScopeInput,
    kAudioObjectPropertyElementMain};

static atomic_bool route_changed = false;

static bool read_u32(AudioObjectID object, const AudioObjectPropertyAddress *address,
                     UInt32 *value) {
    UInt32 size = sizeof(*value);
    return AudioObjectGetPropertyData(object, address, 0, NULL, &size, value) == noErr &&
           size == sizeof(*value);
}

static const char *read_input(AudioDeviceID device) {
    const bool has_mute = AudioObjectHasProperty(device, &input_mute);
    UInt32 muted;
    const bool mute_read = has_mute && read_u32(device, &input_mute, &muted) && muted <= 1;
    if (mute_read && muted == 1) return "muted";

    const bool has_gain = AudioObjectHasProperty(device, &input_gain);
    Float32 gain;
    UInt32 size = sizeof(gain);
    const bool gain_read = has_gain &&
        AudioObjectGetPropertyData(device, &input_gain, 0, NULL, &size, &gain) == noErr &&
        size == sizeof(gain) && isfinite(gain) && gain >= 0.0f && gain <= 1.0f;
    if (gain_read && gain == 0.0f) return "volume-zero";

    if ((has_mute && !mute_read) || (has_gain && !gain_read)) return "read-failed";
    if (!has_mute || !has_gain) return "unsupported";
    return "unmuted";
}

static const char *observe(AudioDeviceID device) {
    UInt32 current, alive;
    if (!read_u32(system_object, &default_input, &current) ||
        !read_u32(device, &device_alive, &alive) || alive != 1) {
        return "device-unavailable";
    }
    if (current != device || atomic_load(&route_changed)) return "device-changed";

    const char *reading = read_input(device);
    // Check again in case the route changed during the read. Never rebind:
    // Chromium can still be using the original input for its current stream.
    if (!read_u32(system_object, &default_input, &current) ||
        !read_u32(device, &device_alive, &alive) || alive != 1) {
        return "device-unavailable";
    }
    if (current != device || atomic_load(&route_changed)) return "device-changed";
    return reading;
}

int main(void) {
    // Listen for transitions which may happen in between requests, including
    // a switch away and back. The process and its listener share one lifetime.
    const OSStatus listening = AudioObjectAddPropertyListenerBlock(
        system_object, &default_input, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0),
        ^(UInt32 count, const AudioObjectPropertyAddress *addresses) {
            (void)count;
            (void)addresses;
            atomic_store(&route_changed, true);
        });
    UInt32 device = kAudioObjectUnknown;
    const bool selected = listening == noErr &&
                          read_u32(system_object, &default_input, &device) &&
                          device != kAudioObjectUnknown;

    // One byte in, one allowlisted line out. EOF ends the helper if main exits.
    // The helper reads properties only. It never opens an audio stream.
    int request;
    while ((request = getchar()) != EOF) {
        if (request != 'r') return 1;
        const char *reply = selected ? observe(device) : "device-unavailable";
        if (puts(reply) == EOF || fflush(stdout) == EOF) return 1;
    }
    return 0;
}
