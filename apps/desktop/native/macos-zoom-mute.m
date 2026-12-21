#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Security/Security.h>
#include <stdio.h>
#include <time.h>

static NSString *const zoomBundleID = @"us.zoom.xos";
static const uint64_t scanBudgetNs = 120 * NSEC_PER_MSEC;

typedef struct {
    NSRunningApplication *__strong process;
    AXUIElementRef window;
} ZoomBinding;

static uint64_t monotonicTime(void) {
    return clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
}

static BOOL isSignedZoom(NSRunningApplication *process) {
    NSDictionary *attributes = @{(__bridge NSString *)kSecGuestAttributePid: @(process.processIdentifier)};
    SecCodeRef code = NULL;
    if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes,
                                     kSecCSDefaultFlags, &code) != errSecSuccess) return NO;

    SecRequirementRef requirement = NULL;
    OSStatus status = SecRequirementCreateWithString(
        CFSTR("anchor apple generic and identifier \"us.zoom.xos\" and certificate leaf[subject.OU] = \"BJ4HAAB9B3\""),
        kSecCSDefaultFlags, &requirement);
    BOOL verified = status == errSecSuccess && SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement) == errSecSuccess;
    if (requirement) CFRelease(requirement);
    CFRelease(code);
    return verified;
}

static id readAttribute(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, attribute, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static NSArray *readBoundedArray(AXUIElementRef element, CFStringRef attribute, CFIndex limit) {
    CFIndex count = 0;
    if (AXUIElementGetAttributeValueCount(element, attribute, &count) != kAXErrorSuccess ||
        count < 0 || count > limit) return nil;
    if (count == 0) return @[];
    CFArrayRef raw = NULL;
    if (AXUIElementCopyAttributeValues(element, attribute, 0, count, &raw) != kAXErrorSuccess) return nil;
    NSArray *values = CFBridgingRelease(raw);
    return values.count == (NSUInteger)count ? values : nil;
}

static BOOL isAXElement(id item) {
    return CFGetTypeID((__bridge CFTypeRef)item) == AXUIElementGetTypeID();
}

static BOOL isMissingAttribute(id value) {
    if (value == NSNull.null) return YES;
    if (CFGetTypeID((__bridge CFTypeRef)value) != AXValueGetTypeID()) return NO;
    AXValueRef axValue = (__bridge AXValueRef)value;
    AXError error;
    return AXValueGetType(axValue) == kAXValueAXErrorType &&
        AXValueGetValue(axValue, kAXValueAXErrorType, &error) &&
        (error == kAXErrorNoValue || error == kAXErrorAttributeUnsupported);
}

// Match only the direct children at the live-verified level of the AX tree.
// A partial read could hide a second match, so it cannot establish uniqueness.
static id uniqueElement(NSArray *elements, NSString *role, NSString *identifier,
                        uint64_t deadline, const char **failure) {
    id match = nil;
    for (id item in elements) {
        if (monotonicTime() >= deadline || !isAXElement(item)) {
            *failure = "read-failed";
            return nil;
        }
        AXUIElementRef element = (__bridge AXUIElementRef)item;
        CFArrayRef raw = NULL;
        NSArray *attributes = @[(__bridge NSString *)kAXRoleAttribute, (__bridge NSString *)kAXIdentifierAttribute];
        if (AXUIElementCopyMultipleAttributeValues(element, (__bridge CFArrayRef)attributes, 0, &raw) != kAXErrorSuccess) {
            *failure = "read-failed";
            return nil;
        }
        NSArray *fields = CFBridgingRelease(raw);
        if (fields.count != 2 || ![fields[0] isKindOfClass:NSString.class]) {
            *failure = "read-failed";
            return nil;
        }
        if (![fields[0] isEqual:role]) continue;
        if (![fields[1] isKindOfClass:NSString.class] && !isMissingAttribute(fields[1])) {
            *failure = "read-failed";
            return nil;
        }
        if (![fields[1] isEqual:identifier]) continue;
        if (match) {
            *failure = "ambiguous";
            return nil;
        }
        match = item;
    }
    return match;
}

static const char *stateForDescription(id description) {
    if ([description isEqual:@"Unmute my audio"]) return "muted";
    if ([description isEqual:@"Mute my audio"]) return "unmuted";
    if ([description isEqual:@"Join audio"]) return "disconnected";
    return "unrecognized";
}

static const char *readMeeting(AXUIElementRef app, ZoomBinding *binding, uint64_t deadline) {
    if (monotonicTime() >= deadline) return "read-failed";
    NSArray *windows = readBoundedArray(app, kAXWindowsAttribute, 12);
    if (!windows) return "read-failed";
    const char *failure = "missing-window";
    __attribute__((objc_precise_lifetime)) id matchingWindow =
        uniqueElement(windows, @"AXWindow", @"zm.meeting.window.main", deadline, &failure);
    if (!matchingWindow) return failure;
    AXUIElementRef window = (__bridge AXUIElementRef)matchingWindow;
    if (binding->window && !CFEqual(binding->window, window)) return "binding-changed";
    if (!binding->window) binding->window = (AXUIElementRef)CFRetain(window);

    id minimized = readAttribute(window, kAXMinimizedAttribute);
    if ([minimized isEqual:@YES]) return "minimized";
    if (![minimized isEqual:@NO] || monotonicTime() >= deadline) return "read-failed";
    NSArray *children = readBoundedArray(window, kAXChildrenAttribute, 64);
    if (!children) return "read-failed";
    failure = "missing-control";
    __attribute__((objc_precise_lifetime)) id matchingMic =
        uniqueElement(children, @"AXButton", @"audio", deadline, &failure);
    if (!matchingMic) return failure;
    AXUIElementRef mic = (__bridge AXUIElementRef)matchingMic;

    if (monotonicTime() >= deadline) return "read-failed";
    NSArray *attributes = @[(__bridge NSString *)kAXEnabledAttribute, (__bridge NSString *)kAXDescriptionAttribute];
    CFArrayRef raw = NULL;
    if (AXUIElementCopyMultipleAttributeValues(mic, (__bridge CFArrayRef)attributes, 0, &raw) != kAXErrorSuccess) return "read-failed";
    NSArray *fields = CFBridgingRelease(raw);
    if (fields.count != 2 || ![fields[0] isEqual:@YES] || monotonicTime() >= deadline) return "read-failed";
    return stateForDescription(fields[1]);
}

static const char *observe(ZoomBinding *binding) {
    if (!AXIsProcessTrusted()) return "permission-denied";
    uint64_t deadline = monotonicTime() + scanBudgetNs;
    NSArray<NSRunningApplication *> *running = [NSRunningApplication runningApplicationsWithBundleIdentifier:zoomBundleID];
    if (running.count > 1) return "ambiguous";
    NSRunningApplication *process = running.firstObject;
    if (binding->process) {
        if (binding->process.terminated) return "binding-changed";
        if (!process) return "app-closed";
        if (process.processIdentifier != binding->process.processIdentifier ||
            ![process.launchDate isEqualToDate:binding->process.launchDate]) return "binding-changed";
    } else {
        if (!process || process.terminated) return "app-closed";
        if (!process.launchDate || !isSignedZoom(process) || process.terminated) return "untrusted-app";
        binding->process = process;
    }

    AXUIElementRef app = AXUIElementCreateApplication(process.processIdentifier);
    const char *state = readMeeting(app, binding, deadline);
    CFRelease(app);
    if (!AXIsProcessTrusted()) return "permission-denied";
    if (process.terminated) return "binding-changed";
    return state;
}

int main(void) {
    @autoreleasepool {
        // This system-wide reference sets a timeout for this helper only.
        // All UI reads below are scoped to the verified Zoom application PID.
        AXUIElementRef system = AXUIElementCreateSystemWide();
        AXError timeout = AXUIElementSetMessagingTimeout(system, 0.035f);
        CFRelease(system);
        if (timeout != kAXErrorSuccess) return 1;

        ZoomBinding binding = {0};
        int request;
        while ((request = getchar()) == 'r') {
            @autoreleasepool {
                if (puts(observe(&binding)) == EOF || fflush(stdout) == EOF) break;
            }
        }
        if (binding.window) CFRelease(binding.window);
        return request == EOF ? 0 : 1;
    }
}
