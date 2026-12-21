#import "away-mask.h"
#include <cassert>

static NSPanel *MakePanel(CGFloat x) {
  NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(x, 3, 12, 12)
    styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
    backing:NSBackingStoreBuffered defer:NO];
  panel.releasedWhenClosed = NO;
  panel.ignoresMouseEvents = YES;
  panel.level = CGShieldingWindowLevel();
  [panel orderFrontRegardless];
  return panel;
}

static bool OnScreen(NSWindow *panel) {
  NSArray *info = CFBridgingRelease(CGWindowListCopyWindowInfo(
    kCGWindowListOptionIncludingWindow, (CGWindowID)panel.windowNumber));
  return [info.firstObject[(id)kCGWindowIsOnscreen] boolValue];
}

int main() {
  @autoreleasepool {
    NSDictionary *locked = @{
      (__bridge NSString *)kCGSessionUserIDKey: @(geteuid()),
      (__bridge NSString *)kCGSessionOnConsoleKey: @YES,
      (__bridge NSString *)kCGSessionLoginDoneKey: @YES,
      @"CGSSessionScreenIsLocked": @YES
    };
    assert(OwnSessionLocked(locked));
    assert(!OwnSessionLocked(nil));
    for (NSString *key in locked) {
      NSMutableDictionary *invalid = [locked mutableCopy];
      [invalid removeObjectForKey:key];
      assert(!OwnSessionLocked(invalid));
      invalid[key] = [key isEqual:(__bridge NSString *)kCGSessionUserIDKey] ? @(geteuid() + 1) : @NO;
      assert(!OwnSessionLocked(invalid));
    }
    puts("PASS only a locked, logged-in session on the current user's console qualifies");
    NSDictionary *(^unlocked)() = ^NSDictionary *{ return nil; };
    OlumeAwaySignal *failed = [OlumeAwaySignal new];
    int pipe = [failed openWriter];
    assert(pipe >= 0);
    close(pipe);
    assert(![failed lockedWithFallback:unlocked]);
    assert([failed lockedWithFallback:^NSDictionary *{ return locked; }]);
    OlumeAwaySignal *invalid = [OlumeAwaySignal new];
    pipe = [invalid openWriter];
    uint8_t unverified = 0;
    assert(write(pipe, &unverified, 1) == 1);
    close(pipe);
    assert(![invalid lockedWithFallback:unlocked]);
    puts("PASS helper exit or invalid signal alone never counts as a lock");
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    NSPanel *first = MakePanel(3), *second = MakePanel(18), *control = MakePanel(33);
    NSPanel *cancelled = MakePanel(48), *rebound = MakePanel(63);
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.25]];
    assert(OnScreen(first) && OnScreen(second) && OnScreen(control) && OnScreen(rebound));
    OlumeAwaySignal *signal = [OlumeAwaySignal new];
    int writer = [signal openWriter];
    assert(writer >= 0);
    assert(WatchAwayMask(first, signal, unlocked));
    assert(WatchAwayMask(second, signal, unlocked));
    assert(WatchAwayMask(rebound, signal, unlocked));
    assert(WatchAwayMask(cancelled, [OlumeAwaySignal new], ^NSDictionary *{ abort(); }));
    [cancelled close];
    usleep(850000);
    assert(OnScreen(first) && OnScreen(second));
    puts("PASS no lock confirmation keeps both covers up, closed cover cancels observation");
    uint8_t verified = 1;
    assert(write(writer, &verified, 1) == 1);
    close(writer);
    usleep(850000);
    assert(OnScreen(first) && OnScreen(second) && OnScreen(rebound));
    assert(WatchAwayMask(rebound, [OlumeAwaySignal new], unlocked));
    for (int i = 0; i < 40 && (OnScreen(first) || OnScreen(second)); i++) usleep(100000);
    assert(!OnScreen(first) && !OnScreen(second) && OnScreen(control) && OnScreen(rebound));
    puts("PASS short lock while main is blocked clears both old covers only, preserves rebound cover");
    [first close];
    [second close];
    [control close];
    [rebound close];
  }
}
