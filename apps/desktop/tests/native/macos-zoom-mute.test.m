#include <assert.h>
#include <string.h>

#define main zoom_helper_main
#include "../../native/macos-zoom-mute.m"
#undef main

int main(void) {
    @autoreleasepool {
        assert(strcmp(stateForDescription(@"Mute my audio"), "unmuted") == 0);
        assert(strcmp(stateForDescription(@"Unmute my audio"), "muted") == 0);
        assert(strcmp(stateForDescription(@"Join audio"), "disconnected") == 0);
        for (id other in @[@"Mute All", @"Mute Audio", @"mute my audio", @"Mute my audio ",
                           @"Audio options", @"إلغاء كتم الصوت", @YES, NSNull.null]) {
            assert(strcmp(stateForDescription(other), "unrecognized") == 0);
        }
        assert(strcmp(stateForDescription(nil), "unrecognized") == 0);
    }
    return 0;
}
