#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>

static bool OwnSessionLocked(NSDictionary *session) {
  NSNumber *uid = session[(__bridge NSString *)kCGSessionUserIDKey];
  return uid && uid.unsignedIntValue == geteuid() &&
    [session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue] &&
    [session[(__bridge NSString *)kCGSessionLoginDoneKey] boolValue] &&
    [session[@"CGSSessionScreenIsLocked"] boolValue];
}

@interface OlumeAwaySignal : NSObject
- (int)openWriter;
- (bool)lockedWithFallback:(NSDictionary *(^)())session;
@end

@implementation OlumeAwaySignal {
  int reader;
  bool confirmed;
}
- (instancetype)init {
  if ((self = [super init])) reader = -1;
  return self;
}
- (int)openWriter {
  int pair[2];
  if (reader >= 0 || pipe(pair) != 0) return -1;
  if (fcntl(pair[0], F_SETFD, FD_CLOEXEC) < 0 || fcntl(pair[1], F_SETFD, FD_CLOEXEC) < 0 ||
      fcntl(pair[0], F_SETFL, O_NONBLOCK) < 0) {
    close(pair[0]);
    close(pair[1]);
    return -1;
  }
  reader = pair[0];
  return pair[1];
}
- (bool)lockedWithFallback:(NSDictionary *(^)())session {
  @synchronized (self) {
    if (confirmed) return true;
    if (reader >= 0) {
      uint8_t byte = 0;
      ssize_t count = read(reader, &byte, 1);
      if (count < 0 && (errno == EAGAIN || errno == EINTR)) return false;
      close(reader);
      reader = -1;
      confirmed = count == 1 && byte == 1;
    }
    if (!confirmed) confirmed = OwnSessionLocked(session());
    return confirmed;
  }
}
- (void)dealloc {
  if (reader >= 0) close(reader);
}
@end

@interface OlumeAwayMask : NSObject
@property(nonatomic, strong) dispatch_source_t timer;
@property(nonatomic, strong) id close;
@end

@implementation OlumeAwayMask
- (void)stop {
  @synchronized (self) {
    if (_timer) dispatch_source_cancel(_timer);
    _timer = nil;
  }
  if (_close) [NSNotificationCenter.defaultCenter removeObserver:_close];
  _close = nil;
}
- (void)dealloc { [self stop]; }
@end

static bool WatchAwayMask(NSWindow *window, OlumeAwaySignal *signal, NSDictionary *(^session)()) {
  static char key;
  using ConnectionID = uint32_t (*)();
  using OrderWindow = int32_t (*)(uint32_t, uint32_t, int32_t, uint32_t);
  static void *library = dlopen(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY);
  static auto connection = library ? (ConnectionID)dlsym(library, "CGSMainConnectionID") : nullptr;
  static auto order = library ? (OrderWindow)dlsym(library, "CGSOrderWindow") : nullptr;
  if (!window || !connection || !order || window.windowNumber <= 0) return false;
  OlumeAwayMask *previous = objc_getAssociatedObject(window, &key);
  const uint32_t cid = connection();
  const uint32_t wid = (uint32_t)window.windowNumber;
  if (!cid) return false;
  [previous stop];
  OlumeAwayMask *watch = [OlumeAwayMask new];
  __weak OlumeAwayMask *weak = watch;
  watch.close = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification
    object:window queue:nil usingBlock:^(NSNotification *) { [weak stop]; }];
  dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0,
    dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0));
  watch.timer = timer;
  __block bool confirmed = false;
  dispatch_source_set_event_handler(timer, ^{
    @autoreleasepool {
      OlumeAwayMask *current = weak;
      if (!current) return;
      if (!confirmed && ![signal lockedWithFallback:session]) return;
      @synchronized (current) {
        if (!current.timer) return;
        if (!confirmed) {
          confirmed = true;
          dispatch_source_set_timer(current.timer, dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC),
            NSEC_PER_SEC, 50 * NSEC_PER_MSEC);
          return;
        }
        if (order(cid, wid, NSWindowOut, 0) == 0) {
          dispatch_source_cancel(current.timer);
          current.timer = nil;
        }
      }
    }
  });
  dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC),
    500 * NSEC_PER_MSEC, 50 * NSEC_PER_MSEC);
  objc_setAssociatedObject(window, &key, watch, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  dispatch_resume(timer);
  return true;
}
