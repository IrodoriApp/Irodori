// Thin OS bindings for the one-shot supervisor. No policy overrides or
// application lookup by bundle ID. An ambiguous launch is not a refusal.
#import <AppKit/AppKit.h>
#include <libproc.h>
#include <pwd.h>
#include <sys/clonefile.h>
#include <sys/event.h>
#include <sys/mount.h>
#include <sys/un.h>

const char *iro_home(void) {
    struct passwd *user = getpwuid(getuid());
    return user ? user->pw_dir : NULL;
}

bool iro_local(void) {
    struct statfs fs;
    return getuid() > 0 && getuid() == geteuid() && !statfs(".", &fs) &&
        !strcmp(fs.f_fstypename, "apfs") && (fs.f_flags & MNT_LOCAL) &&
        !(fs.f_flags & (MNT_RDONLY | MNT_NOEXEC | MNT_IGNORE_OWNERSHIP));
}

uint64_t iro_identity(int pid, const char *expected, int *parent) {
    struct proc_bsdinfo info;
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (pid <= 1 || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)
        || info.pbi_uid != geteuid() || info.pbi_ruid != geteuid() ||
        proc_pidpath(pid, path, sizeof(path)) <= 0 || strcmp(path, expected)) return 0;
    *parent = info.pbi_ppid;
    return info.pbi_start_tvsec * 1000000 + info.pbi_start_tvusec;
}

int iro_watch(int pid) {
    struct kevent change;
    int fd = kqueue();
    if (fd < 0) return -1;
    EV_SET(&change, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT | NOTE_EXEC, 0, NULL);
    if (fcntl(fd, F_SETFD, FD_CLOEXEC) || kevent(fd, &change, 1, NULL, 0, NULL)) {
        close(fd);
        return -1;
    }
    return fd;
}

// 0: still alive, 1: the watched image exited, -1: identity or observation lost.
int iro_exit(int fd, int pid, int milliseconds) {
    struct kevent event;
    struct timespec limit = {milliseconds / 1000, (milliseconds % 1000) * 1000000L};
    int n = kevent(fd, NULL, 0, &event, 1, &limit);
    if (!n) return 0;
    return n == 1 && !(event.flags & EV_ERROR) && event.filter == EVFILT_PROC &&
        event.ident == (uintptr_t)pid && (event.fflags & NOTE_EXIT) &&
        !(event.fflags & NOTE_EXEC) ? 1 : -1;
}

bool iro_unused(const char *path) {
    pid_t pid;
    return proc_listpidspath(PROC_UID_ONLY, geteuid(), path,
        PROC_LISTPIDSPATH_EXCLUDE_EVTONLY, &pid, sizeof(pid)) == 0;
}

int iro_peer(int socket) {
    pid_t pid = 0;
    socklen_t len = sizeof(pid);
    return !getsockopt(socket, SOL_LOCAL, LOCAL_PEERPID, &pid, &len) &&
        len == sizeof(pid) ? pid : 0;
}

int iro_clone(const char *src, const char *dst) {
    return clonefile(src, dst, CLONE_NOFOLLOW | CLONE_NOFOLLOW_ANY);
}

int iro_open(const char *path) {
    @autoreleasepool {
#ifdef IRODORI_BREW_TRIAL
        NSString *identifier = @"io.github.vaclavklima.Irodori.BrewTrial";
#else
        NSString *identifier = @"io.github.vaclavklima.Irodori";
#endif
        NSURL *url = [NSURL fileURLWithPath:@(path) isDirectory:YES];
        NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
        config.allowsRunningApplicationSubstitution = NO;
        config.createsNewApplicationInstance = YES;
        config.promptsUserIfNeeded = YES;
        __block int result = 0;
        __block BOOL done = NO;
        [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:config
            completionHandler:^(NSRunningApplication *app, NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!app && [error.domain isEqual:NSCocoaErrorDomain] &&
                        error.code == NSUserCancelledError) result = -1;
                    if (!error && app && !app.terminated &&
                        [app.bundleURL.path isEqual:url.path] &&
                        [app.bundleIdentifier isEqual:identifier] &&
                        app.processIdentifier > 1) result = app.processIdentifier;
                    done = YES;
                });
            }];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:90];
        while (!done && deadline.timeIntervalSinceNow > 0) {
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        }
        return done ? result : 0;
    }
}
