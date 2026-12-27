import Foundation
import ApplicationServices
import AppKit
import Carbon.HIToolbox
import IOKit.graphics
import Security
import Darwin
import Vision
import LocalAuthentication

#if !DESKTOP_INPUT_TEST
// This guard precedes every entrypoint, including selection and permission UI.
guard let inputCaller = DesktopInputCaller.authenticate() else { exit(77) }
#endif

// Both one-shot and persistent queries recheck the OS session on every read.
func clipboardCounter(portable: Bool) -> String {
  let session = CGSessionCopyCurrentDictionary() as? [String: Any]
  guard let session = session, !(session["CGSSessionScreenIsLocked"] as? Bool ?? false) else { return "unavailable" }
  if portable && (NSPasteboard.general.pasteboardItems?.count ?? 0) > 1 { return "unsupported" }
  return String(NSPasteboard.general.changeCount)
}
#if !DESKTOP_INPUT_TEST
if CommandLine.arguments == [CommandLine.arguments[0], "--clipboard-counter"] {
  // Bounded input and idle exit also release the process if Main disappears.
  var bytes: [UInt8] = []
  while true {
    var descriptor = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
    guard poll(&descriptor, 1, 5000) > 0 else { exit(0) }
    var byte: UInt8 = 0
    guard read(STDIN_FILENO, &byte, 1) == 1 else { exit(0) }
    if byte != 10 {
      bytes.append(byte)
      if bytes.count > 32 { exit(2) }
      continue
    }
    autoreleasepool {
      guard inputCaller.code() != nil else { exit(77) }
      let parts = String(bytes: bytes, encoding: .utf8)?.split(separator: " ") ?? []
      guard parts.count == 2, parts[0].count <= 16, UInt64(parts[0]) != nil,
        parts[1] == "0" || parts[1] == "1" else { exit(2) }
      print("\(parts[0]) \(clipboardCounter(portable: parts[1] == "1"))"); fflush(stdout)
    }
    bytes.removeAll(keepingCapacity: true)
  }
}
#endif
// Expose only the clipboard change counter, never clipboard content on stdout.
if CommandLine.arguments.count == 2 && ["--clipboard-version", "--clipboard-content-version"].contains(CommandLine.arguments[1]) {
  let value = clipboardCounter(portable: CommandLine.arguments[1] == "--clipboard-content-version")
  if value == "unavailable" { exit(2) }
  if value == "unsupported" { exit(3) }
  print(value); exit(0)
}

// Read the actual accessibility selection instead of attributing arbitrary
// background pasteboard changes to a copy shortcut.
if CommandLine.arguments.count == 2 && ["--clipboard-selection", "--clipboard-content-selection"].contains(CommandLine.arguments[1]) {
  let session = CGSessionCopyCurrentDictionary() as? [String: Any]
  guard let session = session, !(session["CGSSessionScreenIsLocked"] as? Bool ?? false),
    AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication else { exit(2) }
  let root = AXUIElementCreateApplication(app.processIdentifier)
  var focused: CFTypeRef?
  guard AXUIElementCopyAttributeValue(root, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
    let focused = focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { exit(2) }
  let element = focused as! AXUIElement
  var subrole: CFTypeRef?
  _ = AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole)
  guard subrole as? String != "AXSecureTextField" else { exit(2) }
  var raw: CFTypeRef?
  let selectionResult = AXUIElementCopyAttributeValue(element, kAXSelectedTextAttribute as CFString, &raw)
  var role: CFTypeRef?
  _ = AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role)
  let nonText = CommandLine.arguments[1] == "--clipboard-content-selection"
    && selectionResult == .attributeUnsupported
    && ["AXImage", "AXButton", "AXGroup", "AXScrollArea", "AXList", "AXTable", "AXOutline", "AXRow", "AXCell"].contains(role as? String ?? "")
  // A confirmed empty selection is different from a failed accessibility read.
  guard selectionResult == .success || selectionResult == .noValue || nonText else { exit(2) }
  let selectionText: String? = (selectionResult == .noValue || nonText) ? "" : raw as? String
  guard let text = selectionText, text.utf16.count <= 16384,
    NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
    let data = try? JSONSerialization.data(withJSONObject: ["text": text]),
    let json = String(data: data, encoding: .utf8) else { exit(2) }
  var current: CFTypeRef?
  guard let latest = CGSessionCopyCurrentDictionary() as? [String: Any],
    !(latest["CGSSessionScreenIsLocked"] as? Bool ?? false),
    AXUIElementCopyAttributeValue(root, kAXFocusedUIElementAttribute as CFString, &current) == .success,
    let current = current, CFEqual(current, element) else { exit(2) }
  print(json); exit(0)
}

// Display configuration is a separate one-shot command; it does not acquire
// input ownership or require Accessibility permission. Only enumerated modes
// can be applied, and changes last for the login session (not permanently).
if CommandLine.arguments.count >= 3 && ["--display-modes", "--display-mode"].contains(CommandLine.arguments[1]) {
  guard let display = UInt32(CommandLine.arguments[2]), CGDisplayIsOnline(display) != 0,
    let modes = CGDisplayCopyAllDisplayModes(display, [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as? [CGDisplayMode],
    let current = CGDisplayCopyDisplayMode(display) else { exit(2) }
  if CommandLine.arguments[1] == "--display-modes" {
    var preferred: [String: CGDisplayMode] = [:]
    for mode in modes where mode.isUsableForDesktopGUI() {
      let key = "\(mode.width)x\(mode.height)"
      if let prior = preferred[key], prior.ioDisplayModeID == current.ioDisplayModeID ||
        (mode.ioDisplayModeID != current.ioDisplayModeID && prior.pixelWidth >= mode.pixelWidth && prior.refreshRate >= mode.refreshRate) { continue }
      preferred[key] = mode
    }
    let result = preferred.values.sorted { $0.width == $1.width ? $0.height < $1.height : $0.width < $1.width }.map {
      ["id": String($0.ioDisplayModeID), "width": $0.width, "height": $0.height,
       "current": $0.ioDisplayModeID == current.ioDisplayModeID,
       "native": ($0.ioFlags & UInt32(kDisplayModeNativeFlag)) != 0] as [String: Any]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: result), let json = String(data: data, encoding: .utf8) else { exit(2) }
    print(json); exit(0)
  }
  guard CommandLine.arguments.count == 4, let modeID = UInt32(CommandLine.arguments[3]),
    let mode = modes.first(where: { $0.ioDisplayModeID == modeID && $0.isUsableForDesktopGUI() }) else { exit(2) }
  var config: CGDisplayConfigRef?
  guard CGBeginDisplayConfiguration(&config) == .success, let config = config else { exit(3) }
  guard CGConfigureDisplayWithDisplayMode(config, display, mode, nil) == .success else {
    CGCancelDisplayConfiguration(config); exit(3)
  }
  guard CGCompleteDisplayConfiguration(config, .forSession) == .success else { exit(3) }
  print("ready"); exit(0)
}

// A private event source keeps remote modifiers separate from physical keyboard state.
let source = CGEventSource(stateID: .privateState)
// Never post events from this source: posted F11/arrow flags accumulate in
// a source's state table and must not become defaults for the next letter.
let keyMetadataSource = CGEventSource(stateID: .privateState)
var keys = Set<CGKeyCode>()
var capsLockActive = false
var buttons = Set<Int>()
var location = CGPoint.zero
var lastSeen = Date()
var lastClickAt = Date.distantPast
var lastClickLocation = CGPoint.zero
var lastClickButton = -1
var clickCount: Int64 = 0
let lock = NSLock()
let modifierKeyCodes: Set<CGKeyCode> = [54, 55, 56, 57, 58, 59, 60, 61, 62]
let keyCodes: [String: CGKeyCode] = [
  "KeyA":0,"KeyS":1,"KeyD":2,"KeyF":3,"KeyH":4,"KeyG":5,"KeyZ":6,"KeyX":7,"KeyC":8,"KeyV":9,
  "KeyB":11,"KeyQ":12,"KeyW":13,"KeyE":14,"KeyR":15,"KeyY":16,"KeyT":17,
  "Digit1":18,"Digit2":19,"Digit3":20,"Digit4":21,"Digit6":22,"Digit5":23,"Equal":24,"Digit9":25,"Digit7":26,"Minus":27,"Digit8":28,"Digit0":29,
  "BracketRight":30,"KeyO":31,"KeyU":32,"BracketLeft":33,"KeyI":34,"KeyP":35,"Enter":36,"KeyL":37,"KeyJ":38,"Quote":39,"KeyK":40,"Semicolon":41,"Backslash":42,"Comma":43,"Slash":44,"KeyN":45,"KeyM":46,"Period":47,
  "Tab":48,"Space":49,"Backquote":50,"Backspace":51,"Escape":53,"MetaRight":54,"MetaLeft":55,"ShiftLeft":56,"CapsLock":57,"AltLeft":58,"ControlLeft":59,"ShiftRight":60,"AltRight":61,"ControlRight":62,
  "F1":122,"F2":120,"F3":99,"F4":118,"F5":96,"F6":97,"F7":98,"F8":100,"F9":101,"F10":109,"F11":103,"F12":111,
  "Insert":114,"Home":115,"PageUp":116,"Delete":117,"End":119,"PageDown":121,"ArrowLeft":123,"ArrowRight":124,"ArrowDown":125,"ArrowUp":126,
]
func flags() -> CGEventFlags {
  var result: CGEventFlags = []
  for (key, flag) in [
    (55, CGEventFlags.maskCommand), (54, .maskCommand),
    (56, .maskShift), (60, .maskShift),
    (58, .maskAlternate), (61, .maskAlternate),
    (59, .maskControl), (62, .maskControl),
  ] {
    if keys.contains(CGKeyCode(key)) { result.insert(flag) }
  }
  if capsLockActive { result.insert(.maskAlphaShift) }
  var raw = result.rawValue
  for (key, mask) in [
    (55, UInt64(0x000008)), (54, UInt64(0x000010)),
    (56, UInt64(0x000002)), (60, UInt64(0x000004)),
    (58, UInt64(0x000020)), (61, UInt64(0x000040)),
    (59, UInt64(0x000001)), (62, UInt64(0x00002000)),
  ] {
    if keys.contains(CGKeyCode(key)) { raw |= mask }
  }
  return CGEventFlags(rawValue: raw)
}
func configureKeyFlags(_ event: CGEvent, _ code: CGKeyCode, _ down: Bool) {
  let metadata = CGEvent(keyboardEventSource: keyMetadataSource, virtualKey: code, keyDown: down)
  var nativeFlags = metadata?.flags ?? []
  nativeFlags.subtract([.maskCommand, .maskShift, .maskAlternate, .maskControl, .maskAlphaShift])
  event.flags = nativeFlags.union(flags())
}
func makeKeyEvent(_ code: CGKeyCode, _ down: Bool) -> CGEvent? {
  let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
  if let event = event {
    if modifierKeyCodes.contains(code) { event.type = .flagsChanged }
    configureKeyFlags(event, code, down)
  }
  return event
}
func applyCapsLockState(_ down: Bool) -> Bool {
  if down {
    if !keys.contains(57) {
      keys.insert(57)
      capsLockActive.toggle()
      return true
    }
    return false
  }
  keys.remove(57)
  return false
}
func selectableInputSources() -> [(id: String, source: TISInputSource)] {
  let filter: [CFString: Any] = [
    kTISPropertyInputSourceCategory: kTISCategoryKeyboardInputSource!,
    kTISPropertyInputSourceIsSelectCapable: true,
    kTISPropertyInputSourceIsEnabled: true,
  ]
  guard let list = TISCreateInputSourceList(filter as CFDictionary, false)?.takeRetainedValue() as? [TISInputSource] else {
    return []
  }
  var result: [(id: String, source: TISInputSource)] = []
  for item in list {
    guard let rawType = TISGetInputSourceProperty(item, kTISPropertyInputSourceType),
      let type = Unmanaged<CFString>.fromOpaque(rawType).takeUnretainedValue() as String?,
      type == (kTISTypeKeyboardLayout as String) || type == (kTISTypeKeyboardInputMode as String),
      let rawId = TISGetInputSourceProperty(item, kTISPropertyInputSourceID)
    else { continue }
    let id = Unmanaged<CFString>.fromOpaque(rawId).takeUnretainedValue() as String
    if !id.isEmpty { result.append((id: id, source: item)) }
  }
  return result
}
func nextInputSourceIndex(ids: [String], currentId: String?) -> Int? {
  guard ids.count > 1 else { return nil }
  if let currentId = currentId, let index = ids.firstIndex(of: currentId) {
    return (index + 1) % ids.count
  }
  return 0
}
func switchInputSource() -> Bool {
  CFRunLoopRunInMode(.defaultMode, 0.01, false)
  let sources = selectableInputSources()
  let current = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue()
  let currentId = current.flatMap { source -> String? in
    guard let raw = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return nil }
    return Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
  }
  if let nextIndex = nextInputSourceIndex(ids: sources.map(\.id), currentId: currentId) {
    let ok = TISSelectInputSource(sources[nextIndex].source) == noErr
    if ok { CFRunLoopRunInMode(.defaultMode, 0.01, false) }
    return ok
  }
  if sources.count == 1 {
    key(56, true)
    key(56, false)
    return true
  }
  return false
}
func key(_ code: CGKeyCode, _ down: Bool) {
  if code == 57 {
    if applyCapsLockState(down) {
      makeKeyEvent(code, capsLockActive)?.post(tap: .cghidEventTap)
      usleep(8000)
    }
    return
  }
  if down { keys.insert(code) } else { keys.remove(code) }
  makeKeyEvent(code, down)?.post(tap: .cghidEventTap)
  usleep(8000)
}
func mouse(_ button: Int, _ down: Bool) {
  let b: CGMouseButton = button == 2 ? .right : button == 1 ? .center : .left
  let type: CGEventType = button == 2 ? (down ? .rightMouseDown : .rightMouseUp) : button == 1 ? (down ? .otherMouseDown : .otherMouseUp) : (down ? .leftMouseDown : .leftMouseUp)
  if down { buttons.insert(button) } else { buttons.remove(button) }
  if down {
    let nearby = hypot(location.x-lastClickLocation.x, location.y-lastClickLocation.y) < 5
    clickCount = button == lastClickButton && nearby && Date().timeIntervalSince(lastClickAt) < 0.5 ? min(3, clickCount + 1) : 1
    lastClickAt = Date(); lastClickLocation = location; lastClickButton = button
  }
  let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location, mouseButton: b)
  event?.setIntegerValueField(.mouseEventClickState, value: clickCount)
  event?.flags = flags()
  event?.post(tap: .cghidEventTap)
}
func releaseAll() {
  for b in Array(buttons) { mouse(b, false) }
  for k in Array(keys) { key(k, false) }
}
// ── 代输入 live view: input reaches only one window of one app ──
// Started with `--window <CGWindowID> <pid>`. Pointer positions arrive as 0–1
// fractions of that window and follow it if it moves; a press or hover must land
// where the window is on top, a drag stays inside it, and releases always land.
// Keys and text go only while the app is focused, never to system shortcuts.
struct HandoffConfine { let window: CGWindowID; let pid: Int32 }
var confine: HandoffConfine?
func confineFrame(_ c: HandoffConfine) -> CGRect? {
  guard let infos = CGWindowListCopyWindowInfo([.optionIncludingWindow], c.window) as? [[String: Any]],
    let info = infos.first, (info[kCGWindowOwnerPID as String] as? Int32) == c.pid,
    info[kCGWindowIsOnscreen as String] as? Bool ?? false,
    let raw = info[kCGWindowBounds as String] as? NSDictionary,
    let bounds = CGRect(dictionaryRepresentation: raw), bounds.width >= 1, bounds.height >= 1 else { return nil }
  return bounds
}
/** The app taking keyboard input right now, read live (a CLI tool's NSWorkspace can lag). */
func confineFocusedPid() -> Int32? {
  let system = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(system, 0.3)
  guard let app = handoffElement(handoffAttr(system, kAXFocusedApplicationAttribute)) else { return nil }
  var pid: Int32 = 0
  return AXUIElementGetPid(app, &pid) == .success ? pid : nil
}
/**
 * Keys go to the focused window of the focused app. Only the confined window
 * itself may take them: another window of the same app (another browser
 * window) is refused, whatever the live view shows.
 */
func confineFocusedWindow(_ c: HandoffConfine) -> Bool {
  guard confineFocusedPid() == c.pid, let bounds = confineFrame(c) else { return false }
  let app = AXUIElementCreateApplication(c.pid)
  AXUIElementSetMessagingTimeout(app, 0.3)
  guard let window = handoffElement(handoffAttr(app, kAXFocusedWindowAttribute)), let frame = handoffFrame(window) else { return false }
  return handoffSameFrame(frame, [Double(bounds.minX), Double(bounds.minY), Double(bounds.width), Double(bounds.height)])
}
let confineSystemKeys: Set<String> = ["Tab", "Space", "Backquote", "Escape", "ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"]
func confined(_ event: [String: Any], _ c: HandoffConfine) -> [String: Any]? {
  switch event["kind"] as? String {
  case "move", "button":
    let up = event["kind"] as? String == "button" && event["down"] as? Bool == false
    guard let frame = confineFrame(c) else {
      // The window is gone: only let go of what is held, where it is.
      return up ? event.merging(["x": Double(location.x), "y": Double(location.y)]) { $1 } : nil
    }
    guard let x = event["x"] as? Double, let y = event["y"] as? Double, x.isFinite, y.isFinite else { return nil }
    let point = CGPoint(x: frame.minX + min(max(x, 0), 1) * (frame.width - 1),
                        y: frame.minY + min(max(y, 0), 1) * (frame.height - 1))
    let result = event.merging(["x": Double(point.x), "y": Double(point.y)]) { $1 }
    if up || !buttons.isEmpty { return result }
    return handoffOwnsPoint(c.pid, point) ? result : nil
  case "key":
    guard let code = event["code"] as? String, let native = keyCodes[code], let down = event["down"] as? Bool else { return nil }
    if !down { return keys.contains(native) ? event : nil }
    if code.hasPrefix("F"), code.count <= 3, Int(code.dropFirst()) != nil { return nil }
    let command = keys.contains(55) || keys.contains(54), control = keys.contains(59) || keys.contains(62)
    if (command || control) && confineSystemKeys.contains(code) || command && control { return nil }
    return confineFocusedWindow(c) ? event : nil
  case "text":
    return confineFocusedWindow(c) ? event : nil
  case "scroll":
    guard let frame = confineFrame(c), frame.contains(location), handoffOwnsPoint(c.pid, location) else { return nil }
    return event
  default:
    return nil
  }
}
func apply(_ event: [String: Any]) {
  if let c = confine, event["kind"] as? String != "release" {
    guard let allowed = confined(event, c) else { return }
    applyEvent(allowed)
  } else {
    applyEvent(event)
  }
}
func applyEvent(_ event: [String: Any]) {
  guard let kind = event["kind"] as? String else { return }
  if kind == "release" { releaseAll(); return }
  if kind == "move" || kind == "button" {
    guard let x = event["x"] as? Double, let y = event["y"] as? Double, x.isFinite, y.isFinite else { return }
    location = CGPoint(x:x,y:y)
    if kind == "button", let button = event["button"] as? Int, let down = event["down"] as? Bool { mouse(button, down) }
    else {
      let b = buttons.contains(0) ? 0 : buttons.contains(2) ? 2 : buttons.contains(1) ? 1 : -1
      let type: CGEventType = b == 0 ? .leftMouseDragged : b == 2 ? .rightMouseDragged : b == 1 ? .otherMouseDragged : .mouseMoved
      let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location, mouseButton: b == 2 ? .right : b == 1 ? .center : .left)
      e?.flags = flags(); e?.post(tap: .cghidEventTap)
    }
  } else if kind == "key", let code = event["code"] as? String, let native = keyCodes[code], let down = event["down"] as? Bool {
    key(native, down)
  } else if kind == "scroll", let dy = event["dy"] as? Double, let dx = event["dx"] as? Double {
    CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: -Int32(dy), wheel2: -Int32(dx), wheel3: 0)?.post(tap: .cghidEventTap)
  } else if kind == "text", let text = event["text"] as? String {
    // Character boundaries prevent splitting a UTF-16 surrogate pair.
    for character in text.prefix(4096) {
      var units = Array(String(character).utf16)
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
        e?.post(tap: .cghidEventTap)
      }
    }
  }
}

func windowDisplay(_ frame: CGRect, _ screens: [(CGDirectDisplayID, CGRect)]) -> CGDirectDisplayID? {
  var area: CGFloat = 0
  var target: CGDirectDisplayID?
  for (id, bounds) in screens {
    let overlap = frame.intersection(bounds)
    if !overlap.isEmpty && overlap.width * overlap.height > area {
      area = overlap.width * overlap.height
      target = id
    }
  }
  return target
}

func activeWindowDisplays() -> [(CGDirectDisplayID, CGRect)] {
  var count: UInt32 = 0
  guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
  var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
  guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
  return ids.prefix(Int(count)).map { ($0, CGDisplayBounds($0)) }
}

struct RemoteFocusedWindow {
  let pid: pid_t
  let element: AXUIElement
  static func current() -> RemoteFocusedWindow? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.12)
    guard let app = handoffElement(handoffAttr(system, kAXFocusedApplicationAttribute)) else { return nil }
    var pid: pid_t = 0
    AXUIElementSetMessagingTimeout(app, 0.12)
    guard AXUIElementGetPid(app, &pid) == .success, pid > 0,
      NSRunningApplication(processIdentifier: pid)?.activationPolicy == .regular,
      let window = handoffElement(handoffAttr(app, kAXFocusedWindowAttribute)) else { return nil }
    AXUIElementSetMessagingTimeout(window, 0.12)
    return RemoteFocusedWindow(pid: pid, element: window)
  }
  func frame() -> CGRect? {
    guard handoffString(element, kAXRoleAttribute) == kAXWindowRole,
      handoffBool(element, kAXMinimizedAttribute) != true,
      let rect = handoffFrame(element), rect.allSatisfy({ $0.isFinite }),
      rect[2] > 0, rect[3] > 0 else { return nil }
    return CGRect(x: rect[0], y: rect[1], width: rect[2], height: rect[3])
  }
  func move(to id: CGDirectDisplayID) -> Bool {
    guard let bounds = frame(), handoffBool(element, "AXFullScreen") != true,
      let screen = NSScreen.screens.first(where: {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
      }) else { return false }
    let visible = screen.visibleFrame
    let top = CGDisplayBounds(CGMainDisplayID()).height - visible.maxY
    var point = CGPoint(x: max(visible.minX, visible.midX - bounds.width / 2).rounded(),
                        y: (top + max(0, (visible.height - bounds.height) / 2)).rounded())
    guard let value = AXValueCreate(.cgPoint, &point), let focused = Self.current(),
      CFEqual(focused.element, element),
      AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, value) == .success,
      let moved = frame() else { return false }
    return windowDisplay(moved, activeWindowDisplays()) == id
  }
}

func dockApplication(at point: CGPoint) -> URL? {
  var hit: AXUIElement?
  let system = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(system, 0.12)
  var pid: pid_t = 0
  guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success,
    let item = hit, AXUIElementGetPid(item, &pid) == .success,
    NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.dock",
    handoffString(item, kAXSubroleAttribute) == "AXApplicationDockItem",
    let url = handoffAttr(item, kAXURLAttribute) as? URL else { return nil }
  return url.standardizedFileURL
}

enum WindowIntent {
  case dock(URL)
  case switched(pid_t)
  case opened(AXUIElement)

  func matches(_ target: RemoteFocusedWindow) -> Bool {
    switch self {
    case .dock(let url):
      return NSRunningApplication(processIdentifier: target.pid)?.bundleURL?.standardizedFileURL == url
    case .switched(let pid): return target.pid != pid
    case .opened(let window): return !CFEqual(target.element, window)
    }
  }
}

final class RemoteWindowFollower {
  private let probes = DispatchQueue(label: "remote.window-display")
  private var generation = 0
  private var shortcut: WindowIntent?
  private var click: (point: CGPoint, intent: WindowIntent)?

  private func probe(_ intent: WindowIntent, serial: Int) {
    let revision = generation
    for delay in [0.12, 0.35, 0.75, 1.5] {
      probes.asyncAfter(deadline: .now() + delay) { [self] in
        lock.lock()
        let current = revision == generation
        lock.unlock()
        guard current, let window = RemoteFocusedWindow.current(), intent.matches(window),
          let rect = window.frame(), let display = windowDisplay(rect, activeWindowDisplays()) else { return }
        lock.lock(); defer { lock.unlock() }
        guard revision == generation else { return }
        generation += 1
        print("focus \(serial) \(display)"); fflush(stdout)
      }
    }
  }

  func observe(_ event: [String: Any]) {
    if let match = gesture(event) {
      probe(match.intent, serial: match.serial)
    }
  }

  func gesture(_ event: [String: Any], dockAt: (CGPoint) -> URL? = dockApplication,
    focusedPid: () -> pid_t? = confineFocusedPid) -> (intent: WindowIntent, serial: Int)? {
    guard let kind = event["kind"] as? String else { return nil }
    if kind == "move" {
      if let click = click, let horizontal = event["x"] as? Double, let vertical = event["y"] as? Double,
        hypot(horizontal - click.point.x, vertical - click.point.y) > 5 { self.click = nil }
      return nil
    }
    generation += 1
    guard let serial = event["windowSequence"] as? Int else { shortcut = nil; click = nil; return nil }
    if kind == "button", event["button"] as? Int == 0, keys.isEmpty,
      let horizontal = event["x"] as? Double, let vertical = event["y"] as? Double {
      shortcut = nil
      let point = CGPoint(x: horizontal, y: vertical)
      if event["down"] as? Bool == true {
        click = nil
        if let url = dockAt(point) {
          click = (point, .dock(url))
        } else if lastClickButton == 0, clickCount == 1, Date().timeIntervalSince(lastClickAt) < 0.5,
          hypot(horizontal - lastClickLocation.x, vertical - lastClickLocation.y) < 5,
          let before = RemoteFocusedWindow.current(),
          NSRunningApplication(processIdentifier: before.pid)?.bundleIdentifier == "com.apple.finder" {
          click = (point, .opened(before.element))
        }
      } else {
        defer { click = nil }
        if let click = click, hypot(horizontal - click.point.x, vertical - click.point.y) <= 5 {
          return (click.intent, serial)
        }
      }
      return nil
    }
    click = nil
    guard kind == "key", let code = event["code"] as? String, let down = event["down"] as? Bool else {
      shortcut = nil
      return nil
    }
    let commandHeld = keys.contains(55) || keys.contains(54)
    if down && commandHeld && keys.isSubset(of: [54, 55, 56, 60, 48])
      && (code == "Tab" || (keys.count == 1 && ["KeyO", "ArrowDown"].contains(code))) {
      if shortcut == nil {
        if code == "Tab", let before = focusedPid() { shortcut = .switched(before) }
        else if code != "Tab", let before = RemoteFocusedWindow.current(),
          code == "KeyO" || NSRunningApplication(processIdentifier: before.pid)?.bundleIdentifier == "com.apple.finder" {
          shortcut = .opened(before.element)
        }
      }
    } else if !down, let intent = shortcut, keys.subtracting([keyCodes[code] ?? 0]).isEmpty {
      shortcut = nil
      return (intent, serial)
    } else if down && code != "ShiftLeft" && code != "ShiftRight" { shortcut = nil }
    return nil
  }
}

// Armed -> draining -> confirming. Draining lets the input helper release its
// pressed keys/buttons before Main opens a dialog; confirming rejects injection.
// Held initiating keys/buttons are consumed through release (including repeats).
struct PointerNotice {
  static let interval = 2.0
  private var lastAt = -Double.infinity
  static func isMove(_ type: CGEventType) -> Bool {
    [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged].contains(type)
  }
  mutating func due(_ now: Double) -> Bool {
    if now - lastAt < Self.interval { return false }
    lastAt = now
    return true
  }
}

enum PrivacyExtraEvent {
  static let systemDefined: UInt32 = 14
  static let rotate: UInt32 = 18
  static let beginGesture: UInt32 = 19
  static let endGesture: UInt32 = 20
  static let gesture: UInt32 = 29
  static let magnify: UInt32 = 30
  static let swipe: UInt32 = 31
  static let smartMagnify: UInt32 = 32
  static let quickLook: UInt32 = 33
  static let pressure: UInt32 = 34
  static let gestureTypeField = CGEventField(rawValue: 110)!
  static let auxControlSubtype: Int16 = 8
  static let auxKeyDownState: Int = 0x0A

  static let gestureRawValues: Set<UInt32> = [
    rotate, beginGesture, endGesture, gesture, magnify, swipe, smartMagnify, quickLook, pressure,
  ]
  static let allRawValues: [UInt32] = [
    systemDefined, rotate, beginGesture, endGesture, gesture, magnify, swipe, smartMagnify, quickLook, pressure,
  ]

  static func isGesture(_ rawType: UInt32) -> Bool {
    gestureRawValues.contains(rawType)
  }

  static func classify(
    rawType: UInt32,
    gestureType: Int64 = 0,
    systemSubtype: Int16 = 0,
    systemData1: Int = 0
  ) -> (swallow: Bool, trigger: Bool) {
    if rawType == systemDefined {
      guard systemSubtype == auxControlSubtype else { return (false, false) }
      let keyState = (systemData1 & 0xFF00) >> 8
      return (true, keyState == auxKeyDownState)
    }
    switch rawType {
    case beginGesture, endGesture:
      return (true, false)
    case rotate, magnify, swipe, smartMagnify, quickLook, pressure:
      return (true, true)
    case gesture:
      let active = gestureType != 0 && gestureType != 1 && gestureType != 2 && gestureType != 6
      return (true, active)
    default:
      return (false, false)
    }
  }
}

func privacyEventMask() -> CGEventMask {
  let standard: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp,
    .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .mouseMoved,
    .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
  var mask = standard.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
  for raw in PrivacyExtraEvent.allRawValues {
    mask |= (CGEventMask(1) << UInt64(raw))
  }
  return mask
}

struct LockKeyGate {
  static let touchIDSubtype: Int16 = 16
  static let debounce = 0.8
  static let ackTimeout = 2.0
  static let idleCheckInterval = 2.0
  static let pendingCheckInterval = 0.25
  private var lastPress = -Double.infinity
  private var pendingSince: Double?

  var hasPending: Bool {
    pendingSince != nil
  }

  var pollInterval: Double {
    pendingSince != nil ? Self.pendingCheckInterval : Self.idleCheckInterval
  }

  static func isTouchIDTap(rawType: UInt32, subtype: Int16) -> Bool {
    rawType == PrivacyExtraEvent.systemDefined && subtype == touchIDSubtype
  }

  mutating func press(now: Double) -> Bool {
    defer { lastPress = now }
    guard now - lastPress > Self.debounce else { return false }
    if pendingSince == nil { pendingSince = now }
    return true
  }

  mutating func acknowledge() {
    pendingSince = nil
  }

  mutating func takePending() -> Bool {
    guard pendingSince != nil else { return false }
    pendingSince = nil
    return true
  }

  mutating func overdue(now: Double) -> Bool {
    guard let since = pendingSince, now - since > Self.ackTimeout else { return false }
    pendingSince = nil
    return true
  }
}

struct LockKeyHealthSchedule {
  static let interval = 1.5
  private var lastCheck = -Double.infinity

  mutating func due(now: Double) -> Bool {
    guard now - lastCheck >= Self.interval else { return false }
    lastCheck = now
    return true
  }
}

final class LockKeys {
  var tap: CFMachPort?
  var gate = LockKeyGate()
  var onPendingChange: (() -> Void)?
  private(set) var ended = false
  private let onFinish: (Bool, Int32) -> Void
  init(onFinish: @escaping (Bool, Int32) -> Void) {
    self.onFinish = onFinish
  }
  func finish(code: Int32, fallback: Bool = false) {
    if ended { return }
    ended = true
    let shouldLock = fallback || gate.takePending()
    if let tap = tap { CGEvent.tapEnable(tap: tap, enable: false) }
    onFinish(shouldLock, code)
  }
}

func isPhysicalPrivacyEvent(_ type: CGEventType, _ event: CGEvent) -> Bool {
  if event.getIntegerValueField(.eventSourceUnixProcessID) != 0 { return false }
  let raw = type.rawValue
  if PrivacyExtraEvent.isGesture(raw) || raw == PrivacyExtraEvent.systemDefined { return true }
  return event.getIntegerValueField(.eventSourceStateID) == Int64(CGEventSourceStateID.hidSystemState.rawValue)
}

struct ExternalRemoteDesktopMatcher {
  static let cacheTTL = 5.0
  static let maxEntries = 32
  static let pathPrefixes = [
    "/System/Library/CoreServices/RemoteManagement/",
  ]
  static let bundleIdentifiers: Set<String> = [
    "com.apple.screensharing.agent",
    "com.apple.screensharing.daemon",
    "com.apple.ScreensharingAgent",
    "com.apple.screensharingd",
    "com.apple.AppleVNCServer",
    "com.apple.RemoteDesktopAgent",
    "com.carriez.rustdesk",
    "com.philandro.anydesk",
    "com.teamviewer.TeamViewer",
    "com.teamviewer.TeamViewerHost",
    "tv.parsec.www",
    "com.p5sys.jump.mac.viewer",
    "com.p5sys.jump.connect",
    "com.youqu.todesk.mac",
    "com.youqu.todesk.mac.service",
    "com.oray.sunlogin.macclient",
    "com.splashtop.Splashtop-Streamer",
    "org.chromium.chromoting",
    "com.nomachine.nxdock",
    "com.nomachine.nxnode",
    "dev.lizardbyte.app.Sunshine",
    "com.zuler.deskin",
    "com.edovia.screens.connect",
    "com.netease.uuremote",
    "com.netease.uuremote.server",
    "com.netease.uuremote.agent",
    "com.netease.uuremote.daemon",
    "com.netease.uuremote.helper",
  ]
  static let executableNames: Set<String> = [
    "ScreensharingAgent",
    "screensharingd",
    "AppleVNCServer",
    "ARDAgent",
    "rustdesk",
    "AnyDesk",
    "TeamViewer",
    "TeamViewer_Service",
    "parsecd",
    "JumpConnect",
    "ToDesk",
    "ToDesk_Service",
    "SunloginClient",
    "SRStreamer",
    "remoting_me2me_host",
    "nxnode",
    "sunshine",
    "DeskIn",
    "UURemote",
    "UURemoteServer",
  ]
  private var cache: [Int32: (matched: Bool, checkedAt: Double)] = [:]

  static func matches(path: String?, bundleId: String?) -> Bool {
    if let bundleId = bundleId,
      bundleIdentifiers.contains(bundleId) || bundleId.hasPrefix("com.netease.uuremote.") {
      return true
    }
    guard let path = path, !path.isEmpty else { return false }
    if pathPrefixes.contains(where: { path.hasPrefix($0) }) { return true }
    if path.contains("/UURemote.app/Contents/") || path.contains("/UU远程.app/Contents/") { return true }
    let name = URL(fileURLWithPath: path).lastPathComponent
    return executableNames.contains(name)
  }

  static func processPath(_ pid: pid_t) -> String? {
    var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
    guard length > 0 else { return nil }
    return String(cString: buffer)
  }

  mutating func isMatch(
    pid: Int32,
    now: Double,
    resolve: (Int32) -> (path: String?, bundleId: String?) = { pid in
      (Self.processPath(pid), NSRunningApplication(processIdentifier: pid)?.bundleIdentifier)
    }
  ) -> Bool {
    guard pid > 0 else { return false }
    if let entry = cache[pid], now - entry.checkedAt < Self.cacheTTL { return entry.matched }
    if cache.count >= Self.maxEntries { cache.removeAll(keepingCapacity: true) }
    let info = resolve(pid)
    let matched = Self.matches(path: info.path, bundleId: info.bundleId)
    cache[pid] = (matched, now)
    return matched
  }
}

struct AwayGuardHealth {
  static let timeout: TimeInterval = 30
  static let retryInterval: TimeInterval = 5
  var lastPing: TimeInterval

  func lockReason(now: TimeInterval, callerAlive: Bool) -> String? {
    if !callerAlive { return "main-gone" }
    return now - lastPing >= Self.timeout ? "main-timeout" : nil
  }

  func needsRetry(now: TimeInterval, callerAlive: Bool) -> Bool {
    callerAlive && now - lastPing >= Self.retryInterval
  }
}

struct AwayInputGate {
  static let scrollPoints = 30.0
  static let modifiers: CGEventFlags = [.maskCommand, .maskShift, .maskControl, .maskAlternate]
  private var scrollSum = 0.0
  private var scrollStart = -Double.infinity
  private var heldModifiers: CGEventFlags
  init(heldModifiers: CGEventFlags = []) {
    self.heldModifiers = heldModifiers.intersection(Self.modifiers)
  }
  mutating func isPresence(
    _ type: CGEventType, flags: CGEventFlags, scroll: Double, now: Double, autorepeat: Bool = false
  ) -> Bool {
    switch type {
    case .keyDown:
      return !autorepeat
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
      return true
    case .flagsChanged:
      let held = flags.intersection(Self.modifiers)
      let pressed = !held.subtracting(heldModifiers).isEmpty
      heldModifiers = held
      return pressed
    case .scrollWheel:
      if now - scrollStart > 1 { scrollStart = now; scrollSum = 0 }
      scrollSum += abs(scroll)
      return scrollSum >= Self.scrollPoints
    default:
      return false
    }
  }
}

struct PrivacyInputGate {
  var phase = 0
  var swallowed = Set<Int64>()
  mutating func consume(physical: Bool, press: Int64?, down: Bool, trigger: Bool, scroll: Bool = false) -> (Bool, Bool) {
    if !physical { return (phase == 2, false) }
    if scroll {
      let notify = phase == 0
      if notify { phase = 1 }
      return (true, notify)
    }
    if let press = press, swallowed.contains(press) {
      if !down { swallowed.remove(press) }
      return (true, false)
    }
    if phase == 0 && trigger {
      phase = 1
      if let press = press, down { swallowed.insert(press) }
      return (true, true)
    }
    if phase == 1 {
      if let press = press, down { swallowed.insert(press) }
      return (true, false)
    }
    return (false, false)
  }
}

// MARK: - Input handoff (代输入)
// One JSON request on stdin, one JSON reply on stdout. Owner values arrive only
// on stdin and are never printed. Text fields only report whether they contain
// text; secure fields never report a value or length.

let handoffMaxWalked = 6000
let handoffMaxEmitted = 1500
let handoffMaxDepth = 64
let handoffInteresting: Set<String> = [
  "AXButton", "AXLink", "AXTextField", "AXTextArea", "AXComboBox", "AXPopUpButton",
  "AXCheckBox", "AXRadioButton", "AXRadioGroup", "AXMenuButton", "AXStaticText",
  "AXHeading", "AXWebArea", "AXDateTimeArea", "AXDisclosureTriangle", "AXTabGroup", "AXSearchField",
  "AXMenuItem", "AXSheet",
]

func handoffAttr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func handoffString(_ element: AXUIElement, _ name: String, limit: Int = 300) -> String? {
  guard let raw = handoffAttr(element, name) else { return nil }
  var text: String?
  if let value = raw as? String { text = value }
  else if let value = raw as? NSAttributedString { text = value.string }
  else if CFGetTypeID(raw) == CFURLGetTypeID() { text = (raw as! URL).absoluteString }
  guard let result = text?.trimmingCharacters(in: .whitespacesAndNewlines), !result.isEmpty else { return nil }
  return String(result.prefix(limit))
}
func handoffBool(_ element: AXUIElement, _ name: String) -> Bool? {
  guard let raw = handoffAttr(element, name) else { return nil }
  if let value = raw as? Bool { return value }
  if let value = raw as? NSNumber { return value.boolValue }
  return nil
}
func handoffFrame(_ element: AXUIElement) -> [Double]? {
  var point = CGPoint.zero, size = CGSize.zero
  guard let p = handoffAttr(element, kAXPositionAttribute), let s = handoffAttr(element, kAXSizeAttribute),
    CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID(),
    AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
  return [Double(point.x), Double(point.y), Double(size.width), Double(size.height)]
}
func handoffChildren(_ element: AXUIElement) -> [AXUIElement] {
  guard let raw = handoffAttr(element, kAXChildrenAttribute), let children = raw as? [AXUIElement] else { return [] }
  return children
}
func handoffElement(_ raw: CFTypeRef?) -> AXUIElement? {
  guard let raw = raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
  return (raw as! AXUIElement)
}
func handoffIsSecure(_ element: AXUIElement) -> Bool {
  handoffString(element, kAXSubroleAttribute) == "AXSecureTextField"
}
/** Identity checked before acting: structure and labels only, never values. */
func handoffFingerprint(_ element: AXUIElement) -> String {
  let titleElement = handoffElement(handoffAttr(element, kAXTitleUIElementAttribute))
  return [
    handoffString(element, kAXRoleAttribute) ?? "",
    handoffString(element, kAXSubroleAttribute) ?? "",
    handoffString(element, kAXTitleAttribute) ?? "",
    handoffString(element, kAXDescriptionAttribute) ?? "",
    handoffString(element, kAXPlaceholderValueAttribute) ?? "",
    titleElement.flatMap { handoffString($0, kAXValueAttribute) ?? handoffString($0, kAXTitleAttribute) } ?? "",
  ].joined(separator: "|")
}
func handoffPrepare(_ app: AXUIElement) {
  AXUIElementSetMessagingTimeout(app, 0.5)
  // Chromium/Electron only build their web accessibility tree for assistive clients.
  AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
}
func handoffWindows(_ app: AXUIElement) -> [AXUIElement] {
  guard let raw = handoffAttr(app, kAXWindowsAttribute), let windows = raw as? [AXUIElement] else { return [] }
  return windows
}
func handoffResolveWindow(_ app: AXUIElement, _ request: [String: Any]) -> (AXUIElement, Int)? {
  let windows = handoffWindows(app)
  if let spec = request["window"] as? [String: Any] {
    let title = spec["title"] as? String
    if let index = spec["index"] as? Int, index >= 0, index < windows.count,
      title == nil || handoffString(windows[index], kAXTitleAttribute) ?? "" == title! { return (windows[index], index) }
    if let title = title, let index = windows.firstIndex(where: { handoffString($0, kAXTitleAttribute) ?? "" == title }) {
      return (windows[index], index)
    }
    return nil
  }
  for name in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
    if let window = handoffElement(handoffAttr(app, name)),
      let index = windows.firstIndex(where: { CFEqual($0, window) }) { return (window, index) }
  }
  return windows.isEmpty ? nil : (windows[0], 0)
}
func handoffResolveRef(_ window: AXUIElement, _ ref: String) -> AXUIElement? {
  var element = window
  for part in ref.split(separator: ".") {
    guard let index = Int(part) else { return nil }
    let children = handoffChildren(element)
    guard index >= 0, index < children.count else { return nil }
    element = children[index]
  }
  return element
}
func handoffNode(_ element: AXUIElement, ref: String, depth: Int, inAlert: Bool) -> [String: Any]? {
  guard let role = handoffString(element, kAXRoleAttribute) else { return nil }
  let subrole = handoffString(element, kAXSubroleAttribute)
  let alertGroup = subrole == "AXApplicationAlert" || subrole == "AXApplicationAlertDialog"
  guard handoffInteresting.contains(role) || alertGroup else { return nil }
  var node: [String: Any] = ["ref": ref, "role": role, "depth": depth, "fp": handoffFingerprint(element)]
  if let subrole = subrole { node["subrole"] = subrole }
  if let title = handoffString(element, kAXTitleAttribute) { node["title"] = title }
  if let description = handoffString(element, kAXDescriptionAttribute) { node["desc"] = description }
  if let placeholder = handoffString(element, kAXPlaceholderValueAttribute) { node["placeholder"] = placeholder }
  if let help = handoffString(element, kAXHelpAttribute) { node["help"] = help }
  if let identifier = handoffString(element, "AXDOMIdentifier", limit: 64) { node["domId"] = identifier }
  if let titleElement = handoffElement(handoffAttr(element, kAXTitleUIElementAttribute)),
    let text = handoffString(titleElement, kAXValueAttribute) ?? handoffString(titleElement, kAXTitleAttribute) {
    node["titleElement"] = text
  }
  node["enabled"] = handoffBool(element, kAXEnabledAttribute) ?? true
  if handoffBool(element, kAXFocusedAttribute) == true { node["focused"] = true }
  if handoffBool(element, "AXRequired") == true { node["required"] = true }
  if let frame = handoffFrame(element) { node["frame"] = frame }
  if inAlert || alertGroup { node["alert"] = true }
  switch role {
  case "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXDateTimeArea":
    if handoffIsSecure(element) {
      node["secure"] = true
    } else if let raw = handoffAttr(element, kAXValueAttribute), let text = raw as? String {
      node["hasValue"] = !text.isEmpty
    }
  case "AXCheckBox", "AXRadioButton":
    if let raw = handoffAttr(element, kAXValueAttribute), let number = raw as? NSNumber { node["checked"] = number.intValue != 0 }
  case "AXPopUpButton", "AXStaticText", "AXHeading":
    if let value = handoffString(element, kAXValueAttribute) { node["value"] = value }
  case "AXWebArea", "AXLink":
    if let url = handoffString(element, kAXURLAttribute, limit: 2048) { node["url"] = url }
  default: break
  }
  if role == "AXPopUpButton" || role == "AXComboBox" {
    let items = handoffMenuItems(element, limit: 200)
    if !items.isEmpty { node["options"] = items }
  }
  if handoffBool(element, kAXExpandedAttribute) == true { node["expanded"] = true }
  return node
}
/** Menu items already exposed under a pop-up (web selects) without opening it. */
func handoffMenuItems(_ element: AXUIElement, limit: Int) -> [String] {
  var result: [String] = []
  var stack: [(AXUIElement, Int)] = handoffChildren(element).map { ($0, 0) }
  while result.count < limit, case let (current, depth)? = stack.popLast() {
    let role = handoffString(current, kAXRoleAttribute)
    if role == "AXMenuItem" || role == "AXListItem" || role == "AXStaticText" && depth > 0 {
      if let title = handoffString(current, kAXTitleAttribute) ?? handoffString(current, kAXValueAttribute)
        ?? handoffString(current, kAXDescriptionAttribute) {
        result.append(title)
        continue
      }
    }
    if depth < 3 { stack.append(contentsOf: handoffChildren(current).reversed().map { ($0, depth + 1) }) }
  }
  return result
}
func handoffSnapshot(_ request: [String: Any]) -> [String: Any] {
  guard let pid = request["pid"] as? Int32 ?? (request["pid"] as? Int).map({ Int32($0) }),
    let running = NSRunningApplication(processIdentifier: pid) else { return ["error": "target_gone"] }
  let app = AXUIElementCreateApplication(pid)
  handoffPrepare(app)
  guard let resolved = handoffResolveWindow(app, request) else { return ["error": "target_gone"] }
  let (window, index) = resolved
  var nodes: [[String: Any]] = []
  var walked = 0
  var stack: [(AXUIElement, String, Int, Bool)] = handoffChildren(window).enumerated().reversed().map { ($0.element, String($0.offset), 1, false) }
  while case let (element, ref, depth, inAlert)? = stack.popLast() {
    walked += 1
    if walked > handoffMaxWalked || nodes.count >= handoffMaxEmitted { break }
    let node = handoffNode(element, ref: ref, depth: depth, inAlert: inAlert)
    if let node = node { nodes.append(node) }
    let role = node?["role"] as? String
    // Interactive leaves: their children are presentation details or menu items read above.
    if ["AXButton", "AXTextField", "AXTextArea", "AXPopUpButton", "AXComboBox", "AXStaticText", "AXCheckBox", "AXRadioButton", "AXSearchField", "AXMenuItem"].contains(role ?? "") { continue }
    if depth >= handoffMaxDepth { continue }
    let alert = inAlert || node?["alert"] as? Bool == true
    let children = handoffChildren(element)
    for (offset, child) in children.enumerated().reversed() { stack.append((child, "\(ref).\(offset)", depth + 1, alert)) }
  }
  var result: [String: Any] = [
    "pid": Int(pid), "app": running.localizedName ?? "", "bundleId": running.bundleIdentifier ?? "",
    "frontmost": NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
    "window": ["index": index, "title": handoffString(window, kAXTitleAttribute) ?? "",
               "frame": handoffFrame(window) ?? [], "modal": handoffBool(window, kAXModalAttribute) ?? false] as [String: Any],
    "nodes": nodes, "truncated": walked > handoffMaxWalked || nodes.count >= handoffMaxEmitted,
  ]
  if let focused = handoffElement(handoffAttr(app, kAXFocusedUIElementAttribute)), handoffIsSecure(focused) {
    result["secureFocused"] = true
  }
  return result
}
/**
 * Whether the agent's next keystrokes would land in a password field: the
 * element at a screen point (top-left origin) of this app, or the app's
 * focused element. Reads roles only, never values.
 */
func handoffSecureTarget(_ request: [String: Any]) -> [String: Any] {
  guard let pid = request["pid"] as? Int32 ?? (request["pid"] as? Int).map({ Int32($0) }),
    NSRunningApplication(processIdentifier: pid) != nil else { return ["error": "target_gone"] }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.5)
  var element: AXUIElement?
  if let point = request["point"] as? [Double], point.count == 2 {
    var hit: AXUIElement?
    if AXUIElementCopyElementAtPosition(app, Float(point[0]), Float(point[1]), &hit) == .success { element = hit }
  } else {
    element = handoffElement(handoffAttr(app, kAXFocusedUIElementAttribute))
  }
  // A secure field may report an inner text element at the point; check two parents.
  var current = element
  for _ in 0..<3 {
    guard let candidate = current else { break }
    if handoffIsSecure(candidate) { return ["secure": true] }
    current = handoffElement(handoffAttr(candidate, kAXParentAttribute))
  }
  return ["secure": false]
}
func handoffWindowList() -> [String: Any] {
  var pids = Set<Int32>()
  if let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
    for info in infos where (info[kCGWindowLayer as String] as? Int) == 0 {
      if let pid = info[kCGWindowOwnerPID as String] as? Int32 { pids.insert(pid) }
    }
  }
  var apps: [[String: Any]] = []
  for pid in pids {
    guard let running = NSRunningApplication(processIdentifier: pid), running.activationPolicy == .regular else { continue }
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 0.3)
    let focused = handoffElement(handoffAttr(element, kAXFocusedWindowAttribute))
    let windows = handoffWindows(element).enumerated().map { offset, window -> [String: Any] in
      ["index": offset, "title": handoffString(window, kAXTitleAttribute) ?? "",
       "frame": handoffFrame(window) ?? [], "focused": focused.map { CFEqual($0, window) } ?? false,
       "minimized": handoffBool(window, kAXMinimizedAttribute) ?? false]
    }
    apps.append(["pid": Int(pid), "app": running.localizedName ?? "", "bundleId": running.bundleIdentifier ?? "",
                 "windows": windows])
  }
  return ["frontmost": Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0), "apps": apps]
}
let handoffSource = CGEventSource(stateID: .privateState)
func handoffKey(_ code: CGKeyCode, flags: CGEventFlags = []) {
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: handoffSource, virtualKey: code, keyDown: down)
    event?.flags = flags
    event?.post(tap: .cghidEventTap)
    usleep(6000)
  }
}
/// Typed keys travel through the window server's queue, while an accessibility press reaches the
/// app at once: give the queue time to drain so a press right after cannot overtake the last keys.
func handoffTypeAndSettle(_ text: String) {
  handoffType(text)
  usleep(useconds_t(min(1_500_000, 300_000 + 10_000 * text.count)))
}
func handoffType(_ text: String) {
  for character in text {
    var units = Array(String(character).utf16)
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: handoffSource, virtualKey: 0, keyDown: down)
      event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
      event?.post(tap: .cghidEventTap)
    }
    usleep(4000)
  }
}
func handoffClick(_ frame: [Double]) {
  guard frame.count == 4, frame[2] > 0, frame[3] > 0 else { return }
  let point = CGPoint(x: frame[0] + frame[2] / 2, y: frame[1] + frame[3] / 2)
  for type in [CGEventType.leftMouseDown, .leftMouseUp] {
    let event = CGEvent(mouseEventSource: handoffSource, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
    event?.setIntegerValueField(.mouseEventClickState, value: 1)
    event?.post(tap: .cghidEventTap)
    usleep(20000)
  }
}
func handoffFocused(_ app: AXUIElement, is element: AXUIElement) -> Bool {
  guard let focused = handoffElement(handoffAttr(app, kAXFocusedUIElementAttribute)) else { return false }
  return CFEqual(focused, element)
}
/// The app that takes typed keys right now, read fresh from accessibility: this short-lived
/// process never runs its event loop, so NSWorkspace's frontmost app goes stale inside it.
func handoffFrontPid() -> Int32? {
  let system = AXUIElementCreateSystemWide()
  for _ in 0..<3 {
    if let focused = handoffElement(handoffAttr(system, kAXFocusedApplicationAttribute)) {
      var pid: pid_t = 0
      if AXUIElementGetPid(focused, &pid) == .success { return pid }
    }
    usleep(20000)
  }
  return nil
}
func handoffWaitFront(_ pid: Int32, _ seconds: Double) -> Bool {
  let deadline = Date().addingTimeInterval(seconds)
  while handoffFrontPid() != pid {
    if Date() >= deadline { return false }
    usleep(40000)
  }
  return true
}
/// Bring the window forward. Reports whether its app now takes keys: typing must never go anywhere else.
@discardableResult
func handoffActivate(_ pid: Int32, _ window: AXUIElement) -> Bool {
  let front = handoffFrontPid() == pid
  if !front {
    _ = NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateIgnoringOtherApps])
    AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  }
  AXUIElementPerformAction(window, kAXRaiseAction as CFString)
  AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
  if front || handoffWaitFront(pid, 0.6) { return true }
  // macOS may refuse to bring another app forward for a background helper. A click on the window's
  // own title bar still does, as the owner's click would; only when that spot is the bare window.
  guard let frame = handoffFrame(window), frame[2] > 60, frame[3] > 30 else { return false }
  let point = CGPoint(x: frame[0] + frame[2] / 2, y: frame[1] + 8)
  var hit: AXUIElement?
  guard handoffOwnsPoint(pid, point),
    AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(point.x), Float(point.y), &hit) == .success,
    let spot = hit, ["AXWindow", "AXStaticText"].contains(handoffString(spot, kAXRoleAttribute) ?? "")
  else { return false }
  handoffClick([point.x - 0.5, point.y - 0.5, 1, 1])
  return handoffWaitFront(pid, 1.0)
}
/// A synthesized click lands on whatever is on top there: only click where this app's window is.
func handoffClickOwned(_ pid: Int32, _ frame: [Double]) -> Bool {
  guard frame.count == 4, handoffOwnsPoint(pid, CGPoint(x: frame[0] + frame[2] / 2, y: frame[1] + frame[3] / 2)) else { return false }
  handoffClick(frame)
  return true
}
func handoffFocus(_ app: AXUIElement, _ element: AXUIElement) -> Bool {
  AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
  usleep(80000)
  if handoffFocused(app, is: element) { return true }
  var pid: pid_t = 0
  if AXUIElementGetPid(app, &pid) == .success, let frame = handoffFrame(element), handoffClickOwned(pid, frame) { usleep(120000) }
  return handoffFocused(app, is: element)
}
func handoffAct(_ request: [String: Any]) -> [String: Any] {
  guard let pid = request["pid"] as? Int32 ?? (request["pid"] as? Int).map({ Int32($0) }),
    NSRunningApplication(processIdentifier: pid) != nil else { return ["error": "target_gone"] }
  let app = AXUIElementCreateApplication(pid)
  handoffPrepare(app)
  guard let window = handoffResolveWindow(app, request)?.0 else { return ["error": "target_gone"] }
  guard let ref = request["ref"] as? String, ref.count <= 512,
    let element = handoffResolveRef(window, ref) else { return ["error": "stale"] }
  if let expected = request["fp"] as? String, handoffFingerprint(element) != expected { return ["error": "stale"] }
  if handoffBool(element, kAXEnabledAttribute) == false { return ["error": "disabled"] }
  let kind = request["kind"] as? String ?? ""
  let front = handoffActivate(pid, window)
  switch kind {
  case "press":
    if AXUIElementPerformAction(element, kAXPressAction as CFString) != .success {
      guard let frame = handoffFrame(element), handoffClickOwned(pid, frame) else { return ["error": "action_failed"] }
    }
    return ["ok": true]
  case "text":
    guard let value = request["value"] as? String, value.utf16.count <= 4096 else { return ["error": "invalid"] }
    let secure = handoffIsSecure(element)
    if !secure, AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFString) == .success,
      (handoffAttr(element, kAXValueAttribute) as? String) == value {
      _ = handoffFocus(app, element)
      return ["ok": true, "method": "set"]
    }
    // Keys go to whichever app is in front: never type unless it is this one.
    guard front, handoffFocus(app, element), handoffFrontPid() == pid else { return ["error": "focus_failed"] }
    handoffKey(0, flags: .maskCommand) // select all
    handoffKey(51) // delete
    guard handoffFocused(app, is: element), handoffFrontPid() == pid else { return ["error": "focus_failed"] }
    handoffTypeAndSettle(value)
    guard handoffFocused(app, is: element) else { return ["error": "focus_lost"] }
    if secure {
      if let count = handoffAttr(element, kAXNumberOfCharactersAttribute) as? NSNumber {
        return count.intValue == value.count ? ["ok": true, "method": "typed"] : ["error": "verify_failed"]
      }
      return ["ok": true, "method": "typed", "unverified": true]
    }
    return (handoffAttr(element, kAXValueAttribute) as? String) == value
      ? ["ok": true, "method": "typed"] : ["ok": true, "method": "typed", "unverified": true]
  case "key":
    guard let name = request["value"] as? String, let code: CGKeyCode = ["return": 36, "escape": 53, "tab": 48][name]
    else { return ["error": "invalid"] }
    if name == "return", !handoffFocused(app, is: element) { _ = handoffFocus(app, element) }
    guard front, handoffFrontPid() == pid else { return ["error": "focus_failed"] }
    handoffKey(code)
    return ["ok": true]
  default:
    return ["error": "invalid"]
  }
}
// ── Screenshot steps: a step the owner answers on a picture of the window ──
let handoffEditableRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
func handoffPid(_ request: [String: Any]) -> Int32? {
  request["pid"] as? Int32 ?? (request["pid"] as? Int).map({ Int32($0) })
}
func handoffNumbers(_ raw: Any?, count: Int) -> [Double]? {
  guard let values = raw as? [Any], values.count == count else { return nil }
  let numbers = values.compactMap { ($0 as? NSNumber)?.doubleValue }
  return numbers.count == count && numbers.allSatisfy({ $0.isFinite }) ? numbers : nil
}
func handoffSameFrame(_ a: [Double]?, _ b: [Double]) -> Bool {
  guard let a = a, a.count == 4, b.count == 4 else { return false }
  return zip(a, b).allSatisfy { abs($0 - $1) <= 1 }
}
/** Bring the window to the front so it can be photographed, and report where it is. */
func handoffRaise(_ request: [String: Any]) -> [String: Any] {
  guard let pid = handoffPid(request), NSRunningApplication(processIdentifier: pid) != nil else { return ["error": "target_gone"] }
  let app = AXUIElementCreateApplication(pid)
  handoffPrepare(app)
  guard let window = handoffResolveWindow(app, request)?.0 else { return ["error": "target_gone"] }
  handoffActivate(pid, window)
  usleep(180000)
  guard let frame = handoffFrame(window), frame[2] > 0, frame[3] > 0 else { return ["error": "target_gone"] }
  var result: [String: Any] = ["frame": frame]
  if let id = handoffWindowID(pid, frame) { result["windowId"] = Int(id) }
  return result
}
/** The window server's id for this app's window at this frame, for a live view of just that window. */
func handoffWindowID(_ pid: Int32, _ frame: [Double]) -> CGWindowID? {
  guard let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
  else { return nil }
  for info in infos where (info[kCGWindowLayer as String] as? Int) == 0 && (info[kCGWindowOwnerPID as String] as? Int32) == pid {
    guard let raw = info[kCGWindowBounds as String] as? NSDictionary, let bounds = CGRect(dictionaryRepresentation: raw),
      handoffSameFrame([Double(bounds.minX), Double(bounds.minY), Double(bounds.width), Double(bounds.height)], frame),
      let id = info[kCGWindowNumber as String] as? Int, id > 0 else { continue }
    return CGWindowID(id)
  }
  return nil
}
/** The window-server id of the app's window at this frame, without bringing it forward (watching a code). */
func handoffWindowIDFor(_ request: [String: Any]) -> [String: Any] {
  guard let pid = handoffPid(request), NSRunningApplication(processIdentifier: pid) != nil,
    let frame = request["frame"] as? [Double], frame.count == 4, frame.allSatisfy({ $0.isFinite }) else { return ["error": "target_gone"] }
  guard let id = handoffWindowID(pid, frame) else { return ["error": "target_gone"] }
  return ["windowId": Int(id)]
}
/** Whether the app's focused element takes typing, and whether it is a password field. Roles only. */
func handoffFocusedField(_ request: [String: Any]) -> [String: Any] {
  guard let pid = handoffPid(request), NSRunningApplication(processIdentifier: pid) != nil else { return ["error": "target_gone"] }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.5)
  guard let focused = handoffElement(handoffAttr(app, kAXFocusedUIElementAttribute)) else { return ["editable": false, "secure": false] }
  let secure = handoffIsSecure(focused)
  let editable = secure || handoffEditableRoles.contains(handoffString(focused, kAXRoleAttribute) ?? "")
  return ["editable": editable, "secure": secure]
}
/** The frontmost on-screen window under a point belongs to this app (a click there reaches it). */
func handoffOwnsPoint(_ pid: Int32, _ point: CGPoint) -> Bool {
  guard let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return false }
  for info in infos {
    if (info[kCGWindowAlpha as String] as? Double ?? 1) <= 0.01 { continue }
    guard let raw = info[kCGWindowBounds as String] as? NSDictionary,
      let bounds = CGRect(dictionaryRepresentation: raw), bounds.contains(point) else { continue }
    return (info[kCGWindowOwnerPID as String] as? Int32) == pid
  }
  return false
}
/**
 * Owner input on a screenshot step. The window must still be where it was
 * photographed; a tap must land inside it and on top; typing goes to the
 * focused field only, and a password goes only into a password field.
 */
func handoffPointer(_ request: [String: Any]) -> [String: Any] {
  guard let pid = handoffPid(request), NSRunningApplication(processIdentifier: pid) != nil else { return ["error": "target_gone"] }
  let app = AXUIElementCreateApplication(pid)
  handoffPrepare(app)
  guard let window = handoffResolveWindow(app, request)?.0 else { return ["error": "target_gone"] }
  guard let expected = handoffNumbers(request["windowFrame"], count: 4) else { return ["error": "invalid"] }
  let front = handoffActivate(pid, window)
  usleep(120000)
  guard handoffSameFrame(handoffFrame(window), expected) else { return ["error": "moved"] }
  switch request["kind"] as? String {
  case "tap":
    guard let point = handoffNumbers(request["point"], count: 2), let area = handoffNumbers(request["area"], count: 4),
      CGRect(x: area[0], y: area[1], width: area[2], height: area[3]).contains(CGPoint(x: point[0], y: point[1]))
    else { return ["error": "invalid"] }
    let target = CGPoint(x: point[0], y: point[1])
    guard handoffOwnsPoint(pid, target) else { return ["error": "covered"] }
    handoffClick([target.x - 0.5, target.y - 0.5, 1, 1])
    return ["ok": true]
  case "type":
    guard let value = request["value"] as? String, value.utf16.count <= 4096 else { return ["error": "invalid"] }
    guard let focused = handoffElement(handoffAttr(app, kAXFocusedUIElementAttribute)) else { return ["error": "focus_failed"] }
    let secure = handoffIsSecure(focused)
    let wantsSecure = request["secure"] as? Bool ?? false
    guard secure || handoffEditableRoles.contains(handoffString(focused, kAXRoleAttribute) ?? "") else { return ["error": "focus_failed"] }
    // A password typed for a password field never lands in a visible one, and the reverse.
    guard secure == wantsSecure else { return ["error": "moved"] }
    guard front, handoffFrontPid() == pid else { return ["error": "focus_failed"] }
    handoffTypeAndSettle(value)
    if request["submit"] as? Bool == true { handoffKey(36) }
    return ["ok": true]
  default:
    return ["error": "invalid"]
  }
}
func handoffRespond(_ value: [String: Any]) -> Never {
  guard let data = try? JSONSerialization.data(withJSONObject: value), let json = String(data: data, encoding: .utf8) else { exit(2) }
  print(json); fflush(stdout); exit(0)
}

/// 代输入 scan-to-sign-in: the QR codes in one photographed window, with what
/// each says and where it sits (fractions of the picture, top-left origin).
/// The picture arrives in memory and is never written anywhere.
func handoffDetectQr(_ data: Data) -> [[String: Any]] {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return [] }
  let request = VNDetectBarcodesRequest()
  request.symbologies = [.qr]
  guard (try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])) != nil else { return [] }
  var found: [[String: Any]] = []
  var seen = Set<String>()
  for case let code as VNBarcodeObservation in request.results ?? [] {
    guard let text = code.payloadStringValue, !text.isEmpty, text.utf16.count <= 2048, seen.insert(text).inserted else { continue }
    let box = code.boundingBox
    found.append(["text": text, "box": [Double(box.minX), Double(1 - box.maxY), Double(box.width), Double(box.height)]])
    if found.count >= 8 { break }
  }
  return found
}

let macViewerKeyCodeNames: [CGKeyCode: String] = Dictionary(uniqueKeysWithValues: keyCodes.map { ($0.value, $0.key) })

enum ViewerShortcutDecision: Equatable {
  case pass
  case escape
  case forward(code: String, down: Bool)
}

struct ViewerShortcutGate {
  var active = true
  var intercepted = Set<CGKeyCode>()

  static func isSystemShortcut(keyCode: CGKeyCode, flags: CGEventFlags) -> Bool {
    let cmd = flags.contains(.maskCommand)
    let ctrl = flags.contains(.maskControl)
    let alt = flags.contains(.maskAlternate)
    if cmd && [48, 49, 50, 4, 46, 12].contains(keyCode) { return true }
    if cmd && alt && keyCode == 53 { return true }
    if ctrl && [49, 123, 124, 125, 126].contains(keyCode) { return true }
    if keyCode == 103 && !cmd && !ctrl && !alt { return true }
    return false
  }

  mutating func handle(
    keyCode: CGKeyCode,
    down: Bool,
    flags: CGEventFlags,
    frontmostMatchesCaller: Bool
  ) -> ViewerShortcutDecision {
    if !active { return .pass }
    if !down && intercepted.remove(keyCode) != nil {
      guard let name = macViewerKeyCodeNames[keyCode] else { return .pass }
      return .forward(code: name, down: false)
    }
    guard frontmostMatchesCaller else { return .pass }
    if down && keyCode == 53 && flags.contains(.maskControl) && flags.contains(.maskAlternate) {
      active = false
      intercepted.removeAll()
      return .escape
    }
    if down && Self.isSystemShortcut(keyCode: keyCode, flags: flags) {
      guard let name = macViewerKeyCodeNames[keyCode] else { return .pass }
      intercepted.insert(keyCode)
      return .forward(code: name, down: true)
    }
    return .pass
  }
}

func viewerShortcutLine(
  code: String,
  down: Bool,
  flags: CGEventFlags,
  isRepeat: Bool
) -> String? {
  let payload: [String: Any] = [
    "type": "key",
    "code": code,
    "down": down,
    "ctrl": flags.contains(.maskControl),
    "alt": flags.contains(.maskAlternate),
    "shift": flags.contains(.maskShift),
    "meta": flags.contains(.maskCommand),
    "repeat": isRepeat,
  ]
  guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
  return String(data: data, encoding: .utf8)
}

#if !DESKTOP_INPUT_TEST
if CommandLine.arguments.contains("--check") {
  print(AXIsProcessTrusted() ? "ready" : "permission"); exit(0)
}
if CommandLine.arguments == [CommandLine.arguments[0], "--handoff-qr"] {
  // One photographed window (JPEG) on stdin: its byte length on a line, then the bytes. Main keeps
  // stdin open (closing it would fail the caller check), so the length marks the end. The reply says
  // only what QR codes it shows.
  let limit = 24 << 20
  var header: [UInt8] = []
  while header.count <= 12 {
    var byte: UInt8 = 0
    guard read(STDIN_FILENO, &byte, 1) == 1 else { break }
    if byte == 10 { break }
    header.append(byte)
  }
  guard let length = Int(String(decoding: header, as: UTF8.self)), length > 0, length <= limit else {
    handoffRespond(["error": "invalid"])
  }
  var data = Data()
  var chunk = [UInt8](repeating: 0, count: 65536)
  while data.count < length {
    let count = read(STDIN_FILENO, &chunk, min(chunk.count, length - data.count))
    if count <= 0 { break }
    data.append(chunk, count: count)
  }
  guard data.count == length, let session = CGSessionCopyCurrentDictionary() as? [String: Any],
    !(session["CGSSessionScreenIsLocked"] as? Bool ?? false) else { handoffRespond(["error": "unavailable"]) }
  handoffRespond(["codes": handoffDetectQr(data)])
}
if CommandLine.arguments.contains("--lock-state") {
  guard let state = CGSessionCopyCurrentDictionary() as? [String: Any],
    state[kCGSessionLoginDoneKey as String] as? Bool == true else { print("unavailable"); exit(0) }
  print(state["CGSSessionScreenIsLocked"] as? Bool == true ? "locked" : "unlocked"); exit(0)
}
if CommandLine.arguments.contains("--request-permission") {
  let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
  print(AXIsProcessTrustedWithOptions(options) ? "ready" : "permission"); exit(0)
}
func ownedConsoleSession() -> [String: Any]? {
  guard let state = CGSessionCopyCurrentDictionary() as? [String: Any],
    (state[kCGSessionUserIDKey as String] as? NSNumber)?.uint32Value == geteuid(),
    state[kCGSessionOnConsoleKey as String] as? Bool == true,
    state[kCGSessionLoginDoneKey as String] as? Bool == true else { return nil }
  return state
}
enum SessionLockFailure: String {
  case session
  case caller
  case permission
  case timeout
}
func systemLockScreen() -> (@convention(c) () -> Int32)? {
  guard let handle = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY),
    let symbol = dlsym(handle, "SACLockScreenImmediate") else { return nil }
  return unsafeBitCast(symbol, to: (@convention(c) () -> Int32).self)
}
let lockShortcutGate = NSLock()
func lockOwnedSession(requireCaller: Bool) -> SessionLockFailure? {
  func awaitLock(_ seconds: TimeInterval) -> SessionLockFailure? {
    let deadline = Date().addingTimeInterval(seconds)
    repeat {
      guard let current = ownedConsoleSession() else { return .session }
      guard !requireCaller || inputCaller.code() != nil else { return .caller }
      if current["CGSSessionScreenIsLocked"] as? Bool == true { return nil }
      usleep(50_000)
    } while Date() < deadline
    return .timeout
  }
  let initial = awaitLock(0)
  if initial != .timeout { return initial }
  let system = systemLockScreen()
  if let lockNow = system {
    _ = lockNow()
    let failure = awaitLock(1.5)
    if failure != .timeout { return failure }
  }
  guard AXIsProcessTrusted() else { return system == nil ? .permission : .timeout }
  lockShortcutGate.withLock {
    key(59, true); key(55, true); key(12, true)
    key(12, false); key(55, false); key(59, false)
  }
  return awaitLock(3)
}
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--verify-owner" {
  guard inputCaller.code() != nil, ownedConsoleSession() != nil else { print("unavailable"); exit(2) }
  let context = LAContext()
  var problem: NSError?
  guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
    print("unavailable"); exit(0)
  }
  let reason = String(CommandLine.arguments[2].prefix(200))
  context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, _ in
    print(success ? "verified" : "denied"); fflush(stdout); exit(0)
  }
  RunLoop.main.run()
  exit(2)
}
if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--lock-screen" {
  if let failure = lockOwnedSession(requireCaller: true) {
    print("lock-failed \(failure.rawValue)"); exit(2)
  }
  print("locked"); exit(0)
}
guard AXIsProcessTrusted() else { print("permission"); fflush(stdout); exit(2) }
if CommandLine.arguments.count == 4 && CommandLine.arguments[1] == "--file-drop-at" {
  guard let session = ownedConsoleSession(), !(session["CGSSessionScreenIsLocked"] as? Bool ?? false),
    let x = Float(CommandLine.arguments[2]), let y = Float(CommandLine.arguments[3]),
    x.isFinite, y.isFinite else { exit(2) }
  let system = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(system, 0.3)
  var hit: AXUIElement?
  var pid: pid_t = 0
  guard AXUIElementCopyElementAtPosition(system, x, y, &hit) == .success, let item = hit,
    AXUIElementGetPid(item, &pid) == .success,
    NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.finder" else { exit(2) }
  func directory(_ url: URL) -> Bool {
    guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost",
      let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey, .isPackageKey])
      else { return false }
    return values.isDirectory == true && values.isSymbolicLink != true && values.isPackage != true
  }
  func outputDirectory(_ url: URL) -> Never {
    guard directory(url), let encoded = try? JSONEncoder().encode(url.standardizedFileURL.path) else { exit(2) }
    FileHandle.standardOutput.write(encoded)
    exit(0)
  }
  func fileURL(_ element: AXUIElement) -> URL? {
    guard let raw = handoffString(element, kAXURLAttribute, limit: 16384),
      let url = URL(string: raw), url.isFileURL else { return nil }
    return url
  }
  func firstItemURL(_ node: AXUIElement, depth: Int, remaining: inout Int) -> URL? {
    guard depth > 0, remaining > 0 else { return nil }
    remaining -= 1
    if let url = fileURL(node) { return url }
    var raw: CFArray?
    guard AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, 8, &raw) == .success,
      let children = raw as? [AXUIElement] else { return nil }
    for child in children {
      if let url = firstItemURL(child, depth: depth - 1, remaining: &remaining) { return url }
    }
    return nil
  }
  func finderFolder(_ window: AXUIElement, _ view: AXUIElement?) -> URL? {
    if let raw = handoffString(window, kAXDocumentAttribute, limit: 16384),
      let url = URL(string: raw), directory(url) { return url }
    var remaining = 36
    if let view = view, let item = firstItemURL(view, depth: 6, remaining: &remaining),
      let title = handoffString(window, kAXTitleAttribute, limit: 1024) {
      let folder = item.deletingLastPathComponent()
      if directory(folder), FileManager.default.displayName(atPath: folder.path) == title { return folder }
    }
    guard let frame = handoffFrame(window), let id = handoffWindowID(pid, frame) else { return nil }
    let command = "tell application id \"com.apple.finder\" to get POSIX path of (target of Finder window id \(id) as alias)"
    guard let script = NSAppleScript(source: command),
      let result = script.executeAndReturnError(nil).stringValue, result.hasPrefix("/") else { return nil }
    return URL(fileURLWithPath: result, isDirectory: true)
  }
  var itemName: String?
  var view: AXUIElement?
  var content = false
  var windowFound = false
  for _ in 0..<24 {
    guard let element = hit else { break }
    let role = handoffString(element, kAXRoleAttribute) ?? ""
    if let url = fileURL(element), directory(url) { outputDirectory(url) }
    if ["AXToolBar", "AXButton", "AXMenuBar", "AXSheet"].contains(role) { exit(2) }
    if ["AXRow", "AXCell"].contains(role) {
      var remaining = 12
      if let url = firstItemURL(element, depth: 4, remaining: &remaining), directory(url) { outputDirectory(url) }
    }
    if ["AXScrollArea", "AXList", "AXOutline", "AXTable", "AXBrowser", "AXGrid"].contains(role) {
      content = true
      if view == nil { view = element }
    }
    if role == "AXStaticText" && itemName == nil {
      itemName = handoffString(element, kAXValueAttribute, limit: 1024)
    }
    if role == "AXWindow" {
      windowFound = true
      if content && handoffString(element, kAXIdentifierAttribute) == "FinderWindow",
        let folder = finderFolder(element, view), directory(folder) {
        if let name = itemName, !name.contains("/"), name != ".", name != ".." {
          let child = folder.appendingPathComponent(name)
          if directory(child) { outputDirectory(child) }
        }
        outputDirectory(folder)
      }
      break
    }
    hit = handoffElement(handoffAttr(element, kAXParentAttribute))
  }
  let point = CGPoint(x: CGFloat(x), y: CGFloat(y))
  let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
  for info in windows {
    guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
      let bounds = info[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary), rect.contains(point),
      let level = info[kCGWindowLayer as String] as? Int else { continue }
    if level == 0 && windowFound { exit(2) }
    if level == Int(CGWindowLevelForKey(.desktopIconWindow)) {
      guard let desktop = FileManager.default.urls(for: .desktopDirectory, in: .userDomainMask).first else { exit(2) }
      if let name = itemName, !name.contains("/"), name != ".", name != ".." {
        let child = desktop.appendingPathComponent(name)
        if directory(child) { outputDirectory(child) }
      }
      outputDirectory(desktop)
    }
  }
  exit(2)
}
final class AwayGuard {
  var tap: CFMachPort?
  var gate = AwayInputGate()
  var health = AwayGuardHealth(lastPing: ProcessInfo.processInfo.systemUptime)
  var pointer = PointerNotice()
  var remoteMatcher = ExternalRemoteDesktopMatcher()
  private(set) var ended = false
  private let lockSession: () -> SessionLockFailure?
  let callerAlive: () -> Bool
  init(lockSession: @escaping () -> SessionLockFailure?, callerAlive: @escaping () -> Bool) {
    self.lockSession = lockSession
    self.callerAlive = callerAlive
  }
  func releaseUnderLock() -> Never {
    lockShortcutGate.withLock {
      if let tap = tap { CGEvent.tapEnable(tap: tap, enable: false) }
      if CommandLine.arguments.last == "--lock-signal" {
        var confirmed: UInt8 = 1
        while write(3, &confirmed, 1) < 0 && errno == EINTR {}
      }
      print("locked"); fflush(stdout); exit(0)
    }
  }
  func finish(lock: Bool, reason: String) {
    if ended { return }
    ended = true
    if !lock { print("released"); fflush(stdout); exit(0) }
    print("reason \(reason)"); fflush(stdout)
    attemptLock()
  }
  private func needsRetry() -> Bool {
    health.needsRetry(now: ProcessInfo.processInfo.systemUptime, callerAlive: callerAlive())
  }
  private func reportFailure(_ failure: SessionLockFailure) -> Never {
    print("lock-failed \(failure.rawValue)"); fflush(stdout); exit(3)
  }
  private func attemptLock() {
    DispatchQueue.global().async { [self] in
      let failure = lockSession()
      DispatchQueue.main.async { [self] in
        guard let failure = failure else { releaseUnderLock() }
        if !needsRetry() { reportFailure(failure) }
        DispatchQueue.main.asyncAfter(deadline: .now() + AwayGuardHealth.retryInterval) { [self] in
          if !needsRetry() { reportFailure(failure) }
          attemptLock()
        }
      }
    }
  }
}
if CommandLine.arguments == [CommandLine.arguments[0], "--away-guard"] ||
  CommandLine.arguments == [CommandLine.arguments[0], "--away-guard", "--lock-signal"] {
  let away = AwayGuard(
    lockSession: { lockOwnedSession(requireCaller: false) },
    callerAlive: { inputCaller.code() != nil }
  )
  signal(SIGPIPE, SIG_IGN)
  var terminations: [DispatchSourceSignal] = []
  for number in [SIGTERM, SIGHUP, SIGINT] {
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler { away.finish(lock: true, reason: "terminated") }
    source.resume()
    terminations.append(source)
  }
  away.gate = AwayInputGate(heldModifiers: CGEventSource.flagsState(.combinedSessionState))
  let mask = privacyEventMask()
  guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
    options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, info in
      let away = Unmanaged<AwayGuard>.fromOpaque(info!).takeUnretainedValue()
      if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if away.ended { return Unmanaged.passUnretained(event) }
        if let tap = away.tap {
          CGEvent.tapEnable(tap: tap, enable: true)
          if CGEvent.tapIsEnabled(tap: tap) { return Unmanaged.passUnretained(event) }
        }
        away.finish(lock: true, reason: "tap-disabled")
        return Unmanaged.passUnretained(event)
      }
      let now = ProcessInfo.processInfo.systemUptime
      let physical = isPhysicalPrivacyEvent(type, event)
      let externalRemote = !physical && away.remoteMatcher.isMatch(
        pid: pid_t(event.getIntegerValueField(.eventSourceUnixProcessID)),
        now: now
      )
      if !physical && !externalRemote { return Unmanaged.passUnretained(event) }
      let rawType = type.rawValue
      if PrivacyExtraEvent.isGesture(rawType) || rawType == PrivacyExtraEvent.systemDefined {
        let nsEvent = rawType == PrivacyExtraEvent.systemDefined ? NSEvent(cgEvent: event) : nil
        let gestureType = rawType == PrivacyExtraEvent.gesture
          ? event.getIntegerValueField(PrivacyExtraEvent.gestureTypeField) : 0
        let (swallow, trigger) = PrivacyExtraEvent.classify(
          rawType: rawType,
          gestureType: gestureType,
          systemSubtype: nsEvent?.subtype.rawValue ?? 0,
          systemData1: nsEvent?.data1 ?? 0
        )
        guard swallow else { return Unmanaged.passUnretained(event) }
        if trigger {
          away.finish(
            lock: true,
            reason: externalRemote ? "remote-input" : (rawType == PrivacyExtraEvent.systemDefined ? "key" : "gesture")
          )
        }
        return nil
      }
      let scroll = Double(abs(event.getIntegerValueField(.scrollWheelEventPointDeltaAxis1))
        + abs(event.getIntegerValueField(.scrollWheelEventPointDeltaAxis2)))
      if PointerNotice.isMove(type) && away.pointer.due(now) { print("pointer"); fflush(stdout) }
      let autorepeat = type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) != 0
      if away.gate.isPresence(type, flags: event.flags, scroll: scroll, now: now, autorepeat: autorepeat) {
        let reason = externalRemote ? "remote-input"
          : type == .scrollWheel ? "scroll" : type == .flagsChanged ? "modifier"
          : type == .keyDown ? "key" : "click"
        away.finish(lock: true, reason: reason)
      }
      return nil
    }, userInfo: Unmanaged.passUnretained(away).toOpaque()), let runSource = CFMachPortCreateRunLoopSource(nil, tap, 0) else {
      print("error"); fflush(stdout); exit(2)
    }
  away.tap = tap
  CFRunLoopAddSource(CFRunLoopGetMain(), runSource, .commonModes)
  CGEvent.tapEnable(tap: tap, enable: true)
  print("ready"); fflush(stdout)
  DispatchQueue.global().async {
    while let command = readLine() {
      DispatchQueue.main.async {
        switch command {
        case "ping": away.health.lastPing = ProcessInfo.processInfo.systemUptime
        case "release": away.finish(lock: false, reason: "")
        case "lock": away.finish(lock: true, reason: "requested")
        default: away.finish(lock: true, reason: "command")
        }
      }
    }
    DispatchQueue.main.async { away.finish(lock: true, reason: "main-closed") }
  }
  let timer = DispatchSource.makeTimerSource(queue: .main)
  timer.schedule(deadline: .now() + 1, repeating: 1)
  timer.setEventHandler {
    if ownedConsoleSession()?["CGSSessionScreenIsLocked"] as? Bool == true {
      away.releaseUnderLock()
    }
    if away.ended { return }
    if let reason = away.health.lockReason(
      now: ProcessInfo.processInfo.systemUptime, callerAlive: away.callerAlive()
    ) {
      away.finish(lock: true, reason: reason)
    }
  }
  timer.resume()
  CFRunLoopRun()
  exit(0)
}
func sessionScreenLocked() -> Bool {
  (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true
}
if CommandLine.arguments == [CommandLine.arguments[0], "--lock-keys"] {
  guard AXIsProcessTrusted() else { print("permission"); fflush(stdout); exit(2) }
  signal(SIGPIPE, SIG_IGN)
  let keys = LockKeys { shouldLock, code in
    if shouldLock {
      print("fallback-lock"); fflush(stdout)
      DispatchQueue.global().async { _ = lockOwnedSession(requireCaller: false); exit(code) }
      return
    }
    exit(code)
  }
  var terminations: [DispatchSourceSignal] = []
  for number in [SIGTERM, SIGHUP, SIGINT] {
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
    source.setEventHandler { keys.finish(code: 0) }
    source.resume()
    terminations.append(source)
  }
  var heartbeat = ProcessInfo.processInfo.systemUptime
  var healthSchedule = LockKeyHealthSchedule()
  let timer = DispatchSource.makeTimerSource(queue: .main)
  var timerInterval = LockKeyGate.idleCheckInterval
  let scheduleTimer: (Double) -> Void = { interval in
    timerInterval = interval
    timer.schedule(
      deadline: .now() + interval,
      repeating: interval,
      leeway: .milliseconds(interval < 1 ? 50 : 250)
    )
  }
  let syncTimerInterval = {
    let next = keys.gate.pollInterval
    if next != timerInterval {
      scheduleTimer(next)
    }
  }
  let mask = CGEventMask(1) << CGEventMask(PrivacyExtraEvent.systemDefined)
  guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
    options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, info in
      let keys = Unmanaged<LockKeys>.fromOpaque(info!).takeUnretainedValue()
      if keys.ended { return Unmanaged.passUnretained(event) }
      if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let tap = keys.tap {
          CGEvent.tapEnable(tap: tap, enable: true)
          if CGEvent.tapIsEnabled(tap: tap) { return Unmanaged.passUnretained(event) }
        }
        print("error"); fflush(stdout)
        keys.finish(code: 2)
        return Unmanaged.passUnretained(event)
      }
      guard isPhysicalPrivacyEvent(type, event), let nsEvent = NSEvent(cgEvent: event),
        LockKeyGate.isTouchIDTap(rawType: type.rawValue, subtype: nsEvent.subtype.rawValue),
        !sessionScreenLocked() else { return Unmanaged.passUnretained(event) }
      if keys.gate.press(now: ProcessInfo.processInfo.systemUptime) {
        print("touch-id"); fflush(stdout)
        keys.onPendingChange?()
      }
      return nil
    }, userInfo: Unmanaged.passUnretained(keys).toOpaque()), let runSource = CFMachPortCreateRunLoopSource(nil, tap, 0) else {
      print("error"); fflush(stdout); exit(2)
    }
  keys.tap = tap
  keys.onPendingChange = syncTimerInterval
  CFRunLoopAddSource(CFRunLoopGetMain(), runSource, .commonModes)
  CGEvent.tapEnable(tap: tap, enable: true)
  print("ready"); fflush(stdout)
  DispatchQueue.global().async {
    while let command = readLine() {
      guard command.utf8.count <= 16 else {
        DispatchQueue.main.async { keys.finish(code: 2) }
        return
      }
      DispatchQueue.main.async {
        heartbeat = ProcessInfo.processInfo.systemUptime
        switch command {
        case "ping": break
        case "ack":
          keys.gate.acknowledge()
          syncTimerInterval()
        default: keys.finish(code: 2)
        }
      }
    }
    DispatchQueue.main.async { keys.finish(code: 0) }
  }
  scheduleTimer(LockKeyGate.idleCheckInterval)
  timer.setEventHandler {
    let now = ProcessInfo.processInfo.systemUptime
    if keys.gate.overdue(now: now) {
      keys.finish(code: 0, fallback: true)
      return
    }
    syncTimerInterval()
    if healthSchedule.due(now: now) {
      if now - heartbeat > 10 || inputCaller.code() == nil || !AXIsProcessTrusted() {
        keys.finish(code: 2)
      }
    }
  }
  timer.resume()
  _ = terminations
  CFRunLoopRun()
  exit(0)
}
if CommandLine.arguments == [CommandLine.arguments[0], "--handoff"] {
  // A single bounded request; values stay on stdin and are never echoed.
  var bytes: [UInt8] = []
  while bytes.count <= 65536 {
    var byte: UInt8 = 0
    guard read(STDIN_FILENO, &byte, 1) == 1 else { break }
    if byte == 10 { break }
    bytes.append(byte)
  }
  guard bytes.count <= 65536, let request = try? JSONSerialization.jsonObject(with: Data(bytes)) as? [String: Any],
    let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { handoffRespond(["error": "unavailable"]) }
  bytes.withUnsafeMutableBufferPointer { buffer in for i in buffer.indices { buffer[i] = 0 } }
  // A locked screen is never read or typed into; the owner unlocks the computer first.
  if session["CGSSessionScreenIsLocked"] as? Bool ?? false { handoffRespond(["error": "locked"]) }
  switch request["op"] as? String {
  case "windows": handoffRespond(handoffWindowList())
  case "snapshot": handoffRespond(handoffSnapshot(request))
  case "act": handoffRespond(handoffAct(request))
  case "secure": handoffRespond(handoffSecureTarget(request))
  case "raise": handoffRespond(handoffRaise(request))
  case "windowid": handoffRespond(handoffWindowIDFor(request))
  case "focused": handoffRespond(handoffFocusedField(request))
  case "pointer": handoffRespond(handoffPointer(request))
  default: handoffRespond(["error": "invalid"])
  }
}
if CommandLine.arguments == [CommandLine.arguments[0], "--viewer-shortcuts"] {
  guard AXIsProcessTrusted() else { print("permission"); fflush(stdout); exit(2) }
  final class ViewerShortcutContext {
    var tap: CFMachPort?
    var gate = ViewerShortcutGate()
    let callerPid: pid_t = getppid()
    let selfPid: pid_t = getpid()
  }
  var heartbeat = ProcessInfo.processInfo.systemUptime
  let context = ViewerShortcutContext()
  let mask = (CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue))
    | (CGEventMask(1) << CGEventMask(CGEventType.keyUp.rawValue))
  guard let tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .defaultTap,
    eventsOfInterest: mask,
    callback: { _, type, event, info in
      let ctx = Unmanaged<ViewerShortcutContext>.fromOpaque(info!).takeUnretainedValue()
      if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let tap = ctx.tap {
          CGEvent.tapEnable(tap: tap, enable: true)
          if CGEvent.tapIsEnabled(tap: tap) { return Unmanaged.passUnretained(event) }
        }
        print("error"); fflush(stdout); exit(2)
      }
      guard type == .keyDown || type == .keyUp else { return Unmanaged.passUnretained(event) }
      let sourcePid = pid_t(event.getIntegerValueField(.eventSourceUnixProcessID))
      if sourcePid == ctx.selfPid { return Unmanaged.passUnretained(event) }
      let keyCode = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
      let down = type == .keyDown
      let isRepeat = down && event.getIntegerValueField(.keyboardEventAutorepeat) != 0
      let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == ctx.callerPid
      switch ctx.gate.handle(
        keyCode: keyCode,
        down: down,
        flags: event.flags,
        frontmostMatchesCaller: frontmost
      ) {
      case .pass:
        return Unmanaged.passUnretained(event)
      case .escape:
        if let tap = ctx.tap { CGEvent.tapEnable(tap: tap, enable: false) }
        print("{\"type\":\"escape\"}"); fflush(stdout)
        DispatchQueue.main.async { exit(0) }
        return nil
      case .forward(let code, let isDown):
        if let line = viewerShortcutLine(code: code, down: isDown, flags: event.flags, isRepeat: isRepeat) {
          print(line); fflush(stdout)
        }
        return nil
      }
    },
    userInfo: Unmanaged.passUnretained(context).toOpaque()
  ), let runSource = CFMachPortCreateRunLoopSource(nil, tap, 0) else {
    print("error"); fflush(stdout); exit(2)
  }
  context.tap = tap
  CFRunLoopAddSource(CFRunLoopGetMain(), runSource, .commonModes)
  CGEvent.tapEnable(tap: tap, enable: true)
  print("ready"); fflush(stdout)
  DispatchQueue.global().async {
    while let command = readLine() {
      guard command == "ping" else { exit(2) }
      DispatchQueue.main.async {
        heartbeat = ProcessInfo.processInfo.systemUptime
      }
    }
    exit(0)
  }
  let timer = DispatchSource.makeTimerSource(queue: .main)
  timer.schedule(deadline: .now() + 1, repeating: 1)
  timer.setEventHandler {
    if ProcessInfo.processInfo.systemUptime - heartbeat > 4 || inputCaller.code() == nil
      || !AXIsProcessTrusted() { exit(2) }
  }
  timer.resume()
  CFRunLoopRun()
  exit(0)
}
if CommandLine.arguments == [CommandLine.arguments[0], "--privacy-input"] {
  var heartbeat = Date()
  var previousApp: NSRunningApplication?
  let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp,
    .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .mouseMoved,
    .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
  let mask = events.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
  // Context remains alive on this run loop until process exit; callbacks never
  // wait on stdin, Main or network and never print event contents.
  let context = UnsafeMutablePointer<PrivacyInputGate>.allocate(capacity: 1)
  context.initialize(to: PrivacyInputGate())
  guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
    options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, info in
      if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        print("error"); fflush(stdout); exit(2)
      }
      let state = info!.assumingMemoryBound(to: PrivacyInputGate.self)
      let physical = event.getIntegerValueField(.eventSourceUnixProcessID) == 0
        && event.getIntegerValueField(.eventSourceStateID) == Int64(CGEventSourceStateID.hidSystemState.rawValue)
      let key = type == .keyDown || type == .keyUp
      let mouseDown = [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(type)
      let mouseUp = [.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(type)
      let press: Int64? = key ? event.getIntegerValueField(.keyboardEventKeycode)
        : (mouseDown || mouseUp ? 100000 + event.getIntegerValueField(.mouseEventButtonNumber) : nil)
      let (consume, notify) = state.pointee.consume(physical: physical, press: press,
        down: type == .keyDown || mouseDown, trigger: type == .keyDown || mouseDown || type == .flagsChanged, scroll: type == .scrollWheel)
      if notify { print("local-input"); fflush(stdout) }
      return consume ? nil : Unmanaged.passUnretained(event)
    }, userInfo: context), let runSource = CFMachPortCreateRunLoopSource(nil, tap, 0) else {
      print("error"); fflush(stdout); exit(2)
    }
  CFRunLoopAddSource(CFRunLoopGetMain(), runSource, .commonModes)
  CGEvent.tapEnable(tap: tap, enable: true)
  print("ready"); fflush(stdout)
  DispatchQueue.global().async {
    while let command = readLine() {
      guard command.utf8.count <= 16 else { exit(2) }
      DispatchQueue.main.async {
        heartbeat = Date()
        switch command {
        case "ping": break
        case "confirm":
          previousApp = NSWorkspace.shared.frontmostApplication
          context.pointee.phase = 2; print("confirmed"); fflush(stdout)
        case "resume":
          _ = previousApp?.activate(options: [.activateIgnoringOtherApps])
          previousApp = nil
          context.pointee.phase = 0; print("ready"); fflush(stdout)
        default: exit(2)
        }
      }
    }
    exit(0) // Process exit removes the tap, even if Main died with a dialog up.
  }
  let timer = DispatchSource.makeTimerSource(queue: .main)
  timer.schedule(deadline: .now() + 1, repeating: 1)
  timer.setEventHandler {
    if Date().timeIntervalSince(heartbeat) > 5 || inputCaller.code() == nil || !AXIsProcessTrusted() { exit(2) }
  }
  timer.resume()
  CFRunLoopRun()
  exit(0)
}
if CommandLine.arguments.count == 4 && CommandLine.arguments[1] == "--window" {
  guard let window = UInt32(CommandLine.arguments[2]), window > 0,
    let pid = Int32(CommandLine.arguments[3]), pid > 0 else { exit(2) }
  confine = HandoffConfine(window: window, pid: pid)
}
print("ready"); fflush(stdout)
let watchdog = DispatchSource.makeTimerSource(queue: .global())
watchdog.schedule(deadline: .now() + 1, repeating: 1)
watchdog.setEventHandler {
  lock.lock(); defer { lock.unlock() }
  if inputCaller.code() == nil { releaseAll(); exit(77) }
  if !AXIsProcessTrusted() { releaseAll(); print("error"); fflush(stdout); exit(2) }
  if Date().timeIntervalSince(lastSeen) > 5 { releaseAll() }
}
watchdog.resume()
signal(SIGTERM, SIG_IGN)
let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
termination.setEventHandler { lock.lock(); releaseAll(); lock.unlock(); exit(0) }
termination.resume()
let follower = confine == nil && CommandLine.arguments.dropFirst() == ["--follow-display"] ? RemoteWindowFollower() : nil
while let line = readLine() {
  guard inputCaller.code() != nil else { lock.lock(); releaseAll(); lock.unlock(); exit(77) }
  guard line.utf8.count <= 65536, let data = line.data(using: .utf8), let events = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { continue }
  lock.lock(); lastSeen = Date()
  var applied = true
  var failureWord = "unmoved"
  for event in events {
    follower?.observe(event)
    if follower != nil, event["kind"] as? String == "moveWindowHere" {
      applied = (event["displayId"] as? String).flatMap { UInt32($0) }.map {
        RemoteFocusedWindow.current()?.move(to: $0) == true
      } ?? false
      if !applied { failureWord = "unmoved" }
    } else if event["kind"] as? String == "switchInputSource" {
      applied = (confine.map { confineFocusedWindow($0) } ?? true) && switchInputSource()
      if !applied { failureWord = "unswitched" }
    } else { apply(event) }
  }
  print(applied ? "ok" : failureWord); fflush(stdout)
  lock.unlock()
}
lock.lock(); releaseAll(); lock.unlock()
#endif
