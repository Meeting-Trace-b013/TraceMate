#include <assert.h>
#include <signal.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#define main zoom_helper_main
#include "../../native/macos-zoom-mute.m"
#undef main

static void assertCode(const char *actual, const char *expected) {
    assert(expected ? actual && strcmp(actual, expected) == 0 : actual == NULL);
}

static void checkDescriptions(void) {
    assert(strcmp(stateForDescription(@"Mute my audio"), "unmuted") == 0);
    assert(strcmp(stateForDescription(@"Unmute my audio"), "muted") == 0);
    assert(strcmp(stateForDescription(@"Join audio"), "disconnected") == 0);
    for (id other in @[@"Mute All", @"Mute Audio", @"mute my audio", @"Mute my audio ",
                       @"Audio options", @"إلغاء كتم الصوت", @YES, NSNull.null]) {
        assert(strcmp(stateForDescription(other), "unrecognized") == 0);
    }
    assert(strcmp(stateForDescription(nil), "unrecognized") == 0);
}

static void checkProcessClassification(void) {
    const ProcessIdentity bound = {42, 1000, 7};
    struct proc_bsdinfo info = {0};
    info.pbi_status = SRUN;
    info.pbi_start_tvsec = 1000;
    info.pbi_start_tvusec = 7;
    assert(classifyProcess(sizeof info, 0, &info, &bound) == ProcessAlive);
    assert(classifyProcess(sizeof info, 0, &info, NULL) == ProcessAlive);
    info.pbi_start_tvusec = 8;
    assert(classifyProcess(sizeof info, 0, &info, &bound) == ProcessExited);
    info.pbi_start_tvusec = 7;
    info.pbi_status = SZOMB;
    assert(classifyProcess(sizeof info, 0, &info, &bound) == ProcessExited);
    assert(classifyProcess(0, ESRCH, &info, &bound) == ProcessExited);
    assert(classifyProcess(0, EPERM, &info, &bound) == ProcessUnreadable);
    assert(classifyProcess(0, 0, &info, &bound) == ProcessUnreadable);
    assert(classifyProcess(sizeof info - 1, 0, &info, &bound) == ProcessUnreadable);
}

// The live trial returned app-closed while LaunchServices briefly listed no
// Zoom app and the same process kept answering. Only the kernel ends a binding.
static void checkBoundProcessDecisions(void) {
    assertCode(boundProcessCheck(ProcessAlive, @[], 42), NULL);
    assertCode(boundProcessCheck(ProcessAlive, @[@42], 42), NULL);
    assertCode(boundProcessCheck(ProcessAlive, @[@43], 42), "binding-changed");
    assertCode(boundProcessCheck(ProcessAlive, @[@42, @43], 42), "ambiguous");
    assertCode(boundProcessCheck(ProcessExited, @[], 42), "app-terminated");
    assertCode(boundProcessCheck(ProcessExited, @[@42], 42), "app-terminated");
    assertCode(boundProcessCheck(ProcessUnreadable, @[@42], 42), "read-failed");
    assertCode(boundProcessCheck(ProcessUnreadable, @[], 42), "read-failed");
}

static void checkKernelProcessReads(void) {
    ProcessIdentity self = {0};
    assert(readProcess(getpid(), NULL, &self) == ProcessAlive);
    assert(self.pid == getpid() && (self.startSec || self.startUsec));
    assert(readProcess(getpid(), &self, NULL) == ProcessAlive);
    ProcessIdentity reused = self;
    reused.startUsec ^= 1;
    assert(readProcess(getpid(), &reused, NULL) == ProcessExited);

    pid_t child = fork();
    assert(child >= 0);
    if (child == 0) {
        pause();
        _exit(0);
    }
    ProcessIdentity bound = {0};
    assert(readProcess(child, NULL, &bound) == ProcessAlive);
    assert(kill(child, SIGKILL) == 0);
    siginfo_t exited;
    assert(waitid(P_PID, (id_t)child, &exited, WEXITED | WNOWAIT) == 0);
    assert(readProcess(child, &bound, NULL) == ProcessExited);
    int status;
    assert(waitpid(child, &status, 0) == child);
    assert(readProcess(child, &bound, NULL) == ProcessExited);
    assertCode(boundProcessCheck(readProcess(child, &bound, NULL), @[], child), "app-terminated");
}

int main(void) {
    @autoreleasepool {
        checkDescriptions();
        checkProcessClassification();
        checkBoundProcessDecisions();
        checkKernelProcessReads();
    }
    return 0;
}
