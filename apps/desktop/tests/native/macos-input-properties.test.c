#include <CoreAudio/CoreAudio.h>
#include <assert.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

static bool has_mute = true, has_gain = true;
static UInt32 mute_value, mute_size = sizeof(UInt32);
static Float32 gain_value = 0.5f;
static UInt32 gain_size = sizeof(Float32);
static OSStatus gain_status = noErr;

static Boolean has_property(AudioObjectID device, const AudioObjectPropertyAddress *address) {
    assert(device == 42);
    assert(address->mScope == kAudioDevicePropertyScopeInput);
    assert(address->mElement == kAudioObjectPropertyElementMain);
    switch (address->mSelector) {
        case kAudioDevicePropertyMute: return has_mute;
        case kAudioDevicePropertyVolumeScalar: return has_gain;
        default: assert(false); return false;
    }
}

static OSStatus get_property(AudioObjectID device, const AudioObjectPropertyAddress *address,
                             UInt32 qualifier_size, const void *qualifier,
                             UInt32 *size, void *result) {
    assert(qualifier_size == 0 && qualifier == NULL);
    assert(has_property(device, address));
    if (address->mSelector == kAudioDevicePropertyMute) {
        assert(*size == sizeof(mute_value));
        memcpy(result, &mute_value, sizeof(mute_value));
        *size = mute_size;
        return noErr;
    }
    assert(*size == sizeof(gain_value));
    memcpy(result, &gain_value, sizeof(gain_value));
    *size = gain_size;
    return gain_status;
}

// Exercise the production classifier against a controlled HAL read.
#define AudioObjectHasProperty has_property
#define AudioObjectGetPropertyData get_property
#define main helper_main
#include "../../native/macos-system-mute.c"
#undef main

static void expect_reading(const char *expected) {
    const char *actual = read_input(42);
    if (strcmp(actual, expected) != 0) {
        fprintf(stderr, "Expected %s, got %s\n", expected, actual);
        exit(1);
    }
}

int main(void) {
    expect_reading("unmuted");
    gain_value = 0.01f;
    expect_reading("unmuted");
    gain_value = 0.0f;
    expect_reading("volume-zero");
    mute_value = 1;
    expect_reading("muted");
    has_gain = false;
    expect_reading("muted");
    mute_value = 0;
    expect_reading("unsupported");
    has_mute = false;
    expect_reading("unsupported");
    has_gain = true;
    expect_reading("volume-zero");
    gain_value = 0.5f;
    expect_reading("unsupported");
    has_mute = true;
    mute_value = 2;
    expect_reading("read-failed");
    gain_value = 0.0f;
    expect_reading("volume-zero");
    mute_value = 0;
    mute_size = 0;
    expect_reading("volume-zero");
    mute_size = sizeof(mute_value);
    gain_size = 0;
    expect_reading("read-failed");
    gain_size = sizeof(gain_value);
    gain_status = kAudioHardwareUnspecifiedError;
    expect_reading("read-failed");
    gain_status = noErr;
    const Float32 invalid_gains[] = {NAN, INFINITY, -0.01f, 1.01f};
    for (size_t index = 0; index < sizeof(invalid_gains) / sizeof(invalid_gains[0]); index++) {
        gain_value = invalid_gains[index];
        expect_reading("read-failed");
    }
    return 0;
}
