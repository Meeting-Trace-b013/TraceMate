#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Security/Security.h>
#include <errno.h>
#include <libproc.h>
#include <stdio.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/proc_info.h>
#include <time.h>

static NSString *const zoomBundleID = @"us.zoom.xos";
static const uint64_t scanBudgetNs = 120 * NSEC_PER_MSEC;

// The kernel identity of the bound Zoom process: PID plus start time, so a
// reused PID never inherits the binding.
typedef struct {
    pid_t pid;
    uint64_t startSec;
    uint64_t startUsec;
} ProcessIdentity;

typedef struct {
    ProcessIdentity process;
    AXUIElementRef window;
} ZoomBinding;

typedef enum { ProcessAlive, ProcessExited, ProcessUnreadable } ProcessStatus;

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

// Without a run loop, NSRunningApplication.terminated never changes and
// LaunchServices can briefly omit a live app. Only the kernel confirms an exit.
static ProcessStatus classifyProcess(int bytes, int error, const struct proc_bsdinfo *info,
                                     const ProcessIdentity *bound) {
    if (bytes != (int)sizeof *info) return error == ESRCH ? ProcessExited : ProcessUnreadable;
    if (info->pbi_status == SZOMB) return ProcessExited;
    if (bound && (info->pbi_start_tvsec != bound->startSec ||
                  info->pbi_start_tvusec != bound->startUsec)) return ProcessExited;
    return ProcessAlive;
}

static ProcessStatus readProcess(pid_t pid, const ProcessIdentity *bound, ProcessIdentity *current) {
    struct proc_bsdinfo info = {0};
    errno = 0;
    int bytes = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof info);
    ProcessStatus status = classifyProcess(bytes, errno, &info, bound);
    if (current && status == ProcessAlive)
        *current = (ProcessIdentity){pid, info.pbi_start_tvsec, info.pbi_start_tvusec};
    return status;
}

// Decides a poll for a bound process from the kernel status and the PIDs that
// LaunchServices currently lists for the Zoom bundle. NULL means read the AX tree.
static const char *boundProcessCheck(ProcessStatus status, NSArray<NSNumber *> *listed, pid_t bound) {
    if (status == ProcessExited) return "app-terminated";
    if (status != ProcessAlive) return "read-failed";
    if (listed.count > 1) return "ambiguous";
    if (listed.count == 1 && listed.firstObject.intValue != bound) return "binding-changed";
    return NULL;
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

// The participant's own item in Zoom's Meeting menu. Host items such as
// "Mute all" never match. NULL means that the menu has no such item.
static const char *stateForMenuTitles(NSArray *titles) {
    const char *state = NULL;
    for (id title in titles) {
        const char *found = NULL;
        if ([title isEqual:@"Unmute audio"]) found = "muted";
        else if ([title isEqual:@"Mute audio"]) found = "unmuted";
        else if ([title isEqual:@"Join audio"]) found = "disconnected";
        if (!found) continue;
        if (state) return NULL;
        state = found;
    }
    return state;
}

typedef enum { MenuUnreadable, MenuNoMeeting, MenuInMeeting } MenuRead;

// The menu decides whenever it has the item: it stays when Zoom hides the
// toolbar or the window. After a failed menu read, a missing button proves
// nothing about the microphone, so only a real button state counts. Without a
// Meeting menu and a meeting window the user is not in a meeting.
static const char *combineReadings(MenuRead read, const char *menu, const char *button) {
    if (read == MenuInMeeting && menu) return menu;
    if (read == MenuNoMeeting && strcmp(button, "missing-window") == 0) return "not-in-meeting";
    if (read != MenuUnreadable) return button;
    if (strcmp(button, "muted") == 0 || strcmp(button, "unmuted") == 0 ||
        strcmp(button, "disconnected") == 0) return button;
    return "read-failed";
}

// The titles of these elements, or nil if any of them cannot be read.
static NSArray *readTitles(NSArray *elements, uint64_t deadline) {
    NSMutableArray *titles = [NSMutableArray arrayWithCapacity:elements.count];
    NSArray *attributes = @[(__bridge NSString *)kAXTitleAttribute];
    for (id item in elements) {
        if (monotonicTime() >= deadline || !isAXElement(item)) return nil;
        CFArrayRef raw = NULL;
        if (AXUIElementCopyMultipleAttributeValues((__bridge AXUIElementRef)item, (__bridge CFArrayRef)attributes, 0, &raw) != kAXErrorSuccess) return nil;
        NSArray *fields = CFBridgingRelease(raw);
        if (fields.count != 1) return nil;
        [titles addObject:[fields[0] isKindOfClass:NSString.class] ? fields[0] : @""];
    }
    return titles;
}

// Reads the closed Meeting menu, which Zoom shows only during a meeting. No
// menu is opened.
static MenuRead readMenu(AXUIElementRef app, uint64_t deadline, const char **state) {
    *state = NULL;
    id bar = readAttribute(app, kAXMenuBarAttribute);
    if (!bar || !isAXElement(bar)) return MenuUnreadable;
    NSArray *menus = readBoundedArray((__bridge AXUIElementRef)bar, kAXChildrenAttribute, 16);
    // The Apple menu and the app menu always exist on a readable menu bar.
    if (menus.count < 2) return MenuUnreadable;
    NSArray *titles = readTitles(menus, deadline);
    if (!titles) return MenuUnreadable;
    NSUInteger meeting = [titles indexOfObject:@"Meeting"];
    if (meeting == NSNotFound) return MenuNoMeeting;
    NSArray *children = readBoundedArray((__bridge AXUIElementRef)menus[meeting], kAXChildrenAttribute, 2);
    if (children.count != 1 || !isAXElement(children.firstObject)) return MenuUnreadable;
    NSArray *items = readBoundedArray((__bridge AXUIElementRef)children.firstObject, kAXChildrenAttribute, 64);
    NSArray *itemTitles = items ? readTitles(items, deadline) : nil;
    if (!itemTitles) return MenuUnreadable;
    *state = stateForMenuTitles(itemTitles);
    return MenuInMeeting;
}

static const char *readMicrophone(AXUIElementRef app, ZoomBinding *binding, uint64_t deadline) {
    const char *menu = NULL;
    MenuRead read = readMenu(app, deadline, &menu);
    const char *button = menu ? menu : readMeeting(app, binding, deadline);
    return combineReadings(read, menu, button);
}

static const char *observe(ZoomBinding *binding) {
    if (!AXIsProcessTrusted()) return "permission-denied";
    uint64_t deadline = monotonicTime() + scanBudgetNs;
    NSArray<NSRunningApplication *> *running = [NSRunningApplication runningApplicationsWithBundleIdentifier:zoomBundleID];
    pid_t pid = binding->process.pid;
    if (pid) {
        NSMutableArray<NSNumber *> *listed = [NSMutableArray arrayWithCapacity:running.count];
        for (NSRunningApplication *app in running) [listed addObject:@(app.processIdentifier)];
        const char *failure = boundProcessCheck(readProcess(pid, &binding->process, NULL), listed, pid);
        if (failure) return failure;
    } else {
        if (running.count > 1) return "ambiguous";
        NSRunningApplication *process = running.firstObject;
        if (!process) return "app-closed";
        ProcessIdentity identity = {0};
        ProcessStatus status = readProcess(process.processIdentifier, NULL, &identity);
        if (status != ProcessAlive) return status == ProcessExited ? "app-closed" : "read-failed";
        if (!isSignedZoom(process)) return "untrusted-app";
        // The signature check must apply to the same process that gets bound.
        status = readProcess(identity.pid, &identity, NULL);
        if (status != ProcessAlive) return status == ProcessExited ? "app-closed" : "read-failed";
        binding->process = identity;
        pid = identity.pid;
    }

    AXUIElementRef app = AXUIElementCreateApplication(pid);
    const char *state = readMicrophone(app, binding, deadline);
    CFRelease(app);
    if (!AXIsProcessTrusted()) return "permission-denied";
    // Discard a reading taken while the bound process was exiting.
    const char *ended = boundProcessCheck(readProcess(pid, &binding->process, NULL), @[], pid);
    return ended ? ended : state;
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
