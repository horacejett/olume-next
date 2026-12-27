// Compiled with the real helper and DESKTOP_INPUT_TEST. Never posts OS events
// or requests permissions: these assertions inspect constructed CGEvents only.
for down in [true, false] {
  keys = []
  let desktop = makeKeyEvent(103, down)!
  precondition(desktop.flags.contains(.maskSecondaryFn), "F11 must match the system shortcut")
  precondition(!desktop.flags.contains(.maskControl))

  keys = [59]
  let windows = makeKeyEvent(126, down)!
  precondition(windows.flags.contains([.maskControl, .maskSecondaryFn, .maskNumericPad]),
               "Control-Up must retain both the remote modifier and intrinsic arrow flags")

  keys = [55, 56]
  let letter = makeKeyEvent(0, down)!
  precondition(letter.flags.contains([.maskCommand, .maskShift]))
  precondition(!letter.flags.contains(.maskSecondaryFn), "Letters must not become function keys")

  keys = []
  precondition(!makeKeyEvent(0, down)!.flags.contains(.maskCommand), "Released modifiers must clear")
  // Simulate flags left in the sending source by earlier F11 / arrow events.
  letter.flags.formUnion([.maskSecondaryFn, .maskNumericPad, .maskControl])
  configureKeyFlags(letter, 0, down)
  precondition(letter.flags.intersection([.maskSecondaryFn, .maskNumericPad, .maskControl, .maskCommand, .maskShift]).isEmpty,
               "Previous shortcut flags must not leak into ordinary typing")
  let control = makeKeyEvent(59, down)!
  precondition(control.type == .flagsChanged, "Modifier keys must emit flagsChanged")
  precondition(!control.flags.contains(.maskSecondaryFn), "Control must not inherit F11's Fn state")

  keys = [60]
  let rightShift = makeKeyEvent(60, down)!
  precondition(rightShift.type == .flagsChanged && rightShift.flags.contains(.maskShift))
  precondition((rightShift.flags.rawValue & 0x000004) != 0, "Right Shift must set right-side mask")

  keys = [54]
  let rightCmd = makeKeyEvent(54, down)!
  precondition(rightCmd.type == .flagsChanged && rightCmd.flags.contains(.maskCommand))
  precondition((rightCmd.flags.rawValue & 0x000010) != 0, "Right Command must set right-side mask")

  keys = []
  capsLockActive = true
  let caps = makeKeyEvent(57, down)!
  precondition(caps.type == .flagsChanged && caps.flags.contains(.maskAlphaShift))
  let upperLetter = makeKeyEvent(0, down)!
  precondition(upperLetter.type == (down ? .keyDown : .keyUp))
  precondition(upperLetter.flags.contains(.maskAlphaShift))
  capsLockActive = false
}
precondition(keyCodes["CapsLock"] == 57 && keyCodes["ShiftRight"] == 60 && keyCodes["ControlRight"] == 62 && keyCodes["AltRight"] == 61 && keyCodes["MetaRight"] == 54)
keys = []
capsLockActive = false
precondition(applyCapsLockState(true) && capsLockActive)
precondition(!applyCapsLockState(true) && capsLockActive)
precondition(!applyCapsLockState(false) && capsLockActive)
keys = [57]
releaseAll()
precondition(keys.isEmpty && capsLockActive, "releaseAll must clear held keys without resetting latched Caps Lock")
precondition(applyCapsLockState(true) && !capsLockActive)
precondition(!applyCapsLockState(false) && !capsLockActive)
print("native keyboard flags passed")

for press: Int64 in [36, 100000] {
  var gate = PrivacyInputGate()
  precondition(gate.consume(physical: false, press: press, down: true, trigger: true) == (false, false))
  precondition(gate.consume(physical: true, press: press, down: true, trigger: true) == (true, true))
  precondition(gate.consume(physical: false, press: press, down: false, trigger: false) == (false, false))
  gate.phase = 2
  precondition(gate.consume(physical: false, press: press, down: true, trigger: true) == (true, false))
  precondition(gate.consume(physical: true, press: press, down: true, trigger: true) == (true, false))
  precondition(gate.consume(physical: true, press: press, down: false, trigger: false) == (true, false))
  precondition(gate.consume(physical: true, press: press, down: true, trigger: true) == (false, false))
  gate.phase = 0
  precondition(gate.consume(physical: false, press: press, down: true, trigger: true) == (false, false))
}

var wheelGate = PrivacyInputGate()
for phase in [0, 1, 2, 0] {
  wheelGate.phase = phase
  precondition(wheelGate.consume(physical: false, press: nil, down: false, trigger: false, scroll: true) == (phase == 2, false))
  precondition(wheelGate.consume(physical: true, press: nil, down: false, trigger: false, scroll: true) == (true, phase == 0))
  precondition(wheelGate.swallowed.isEmpty)
}

// 代输入 live view: decisions only, nothing is posted. A window id and pid that
// cannot exist stand in for a window that is gone or an app that is not focused.
do {
  let absent = HandoffConfine(window: 0xFFFF_FFF0, pid: 99_999_999)
  keys = []; buttons = []; location = CGPoint(x: 40, y: 50)
  precondition(confined(["kind": "move", "x": 0.5, "y": 0.5], absent) == nil, "No window, no pointer")
  precondition(confined(["kind": "button", "button": 0, "down": true, "x": 0.5, "y": 0.5], absent) == nil)
  let up = confined(["kind": "button", "button": 0, "down": false, "x": 0.9, "y": 0.9], absent)
  precondition(up?["x"] as? Double == 40 && up?["y"] as? Double == 50, "A release always lands where the pointer is")
  precondition(confined(["kind": "scroll", "dx": 0.0, "dy": 3.0], absent) == nil)
  precondition(confined(["kind": "text", "text": "a"], absent) == nil, "Typing only while the app is focused")
  precondition(confined(["kind": "key", "code": "KeyA", "down": true], absent) == nil)
  precondition(confined(["kind": "key", "code": "F3", "down": true], absent) == nil, "No function keys")
  precondition(confined(["kind": "key", "code": "KeyA", "down": false], absent) == nil, "Nothing to release")
  keys = [0]
  precondition(confined(["kind": "key", "code": "KeyA", "down": false], absent) != nil, "A held key is always released")
  keys = [55]
  precondition(confined(["kind": "key", "code": "Tab", "down": true], absent) == nil, "No app switcher")
  keys = [55, 59]
  precondition(confined(["kind": "key", "code": "KeyQ", "down": true], absent) == nil, "No lock-screen shortcut")
  precondition(confined(["kind": "wheel"], absent) == nil)
  keys = []
}
print("native window confinement passed")

// 代输入 scan-to-sign-in: a code drawn into a larger picture is found, with its content and place.
do {
  let filter = CIFilter(name: "CIQRCodeGenerator")!
  filter.setValue("https://login.example.com/qr?token=abc".data(using: .utf8), forKey: "inputMessage")
  let code = filter.outputImage!.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
  let canvas = CIImage(color: .white).cropped(to: CGRect(x: 0, y: 0, width: 1200, height: 800))
  let placed = code.transformed(by: CGAffineTransform(translationX: 700, y: 300)).composited(over: canvas)
  let rep = NSBitmapImageRep(ciImage: placed)
  let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85])!
  let codes = handoffDetectQr(jpeg)
  precondition(codes.count == 1 && codes[0]["text"] as? String == "https://login.example.com/qr?token=abc", "The code says what it was made with")
  let box = codes[0]["box"] as! [Double]
  precondition(box[0] > 0.55 && box[0] < 0.65 && box[1] > 0.2 && box[1] < 0.36, "Top-left origin, as fractions")
  precondition(handoffDetectQr(Data([1, 2, 3])).isEmpty, "Not a picture, no codes")
}
print("native qr detection passed")

do {
  var gate = AwayInputGate()
  for type in [CGEventType.keyUp, .leftMouseUp, .rightMouseUp, .otherMouseUp, .mouseMoved, .leftMouseDragged] {
    precondition(!gate.isPresence(type, flags: [], scroll: 0, now: 0), "Releases and drift are noise")
  }
  precondition(!gate.isPresence(.flagsChanged, flags: [], scroll: 0, now: 0), "A modifier release is noise")
  precondition(!gate.isPresence(.flagsChanged, flags: .maskAlphaShift, scroll: 0, now: 0), "Caps Lock alone is noise")
  precondition(gate.isPresence(.flagsChanged, flags: .maskCommand, scroll: 0, now: 0), "Pressing a modifier is presence")
  precondition(gate.isPresence(.keyDown, flags: [], scroll: 0, now: 0))
  precondition(gate.isPresence(.leftMouseDown, flags: [], scroll: 0, now: 0))
  precondition(!gate.isPresence(.scrollWheel, flags: [], scroll: 10, now: 1), "One wheel tick is noise")
  precondition(!gate.isPresence(.scrollWheel, flags: [], scroll: 10, now: 3), "Ticks seconds apart do not add up")
  precondition(!gate.isPresence(.scrollWheel, flags: [], scroll: 10, now: 3.2))
  precondition(gate.isPresence(.scrollWheel, flags: [], scroll: 10, now: 3.4), "A real scroll is presence")
}
do {
  var gate = AwayInputGate(heldModifiers: [.maskControl, .maskShift])
  precondition(!gate.isPresence(.keyDown, flags: [.maskControl, .maskShift], scroll: 0, now: 0, autorepeat: true),
               "A shortcut key still held down is not someone returning")
  precondition(!gate.isPresence(.keyUp, flags: [.maskControl, .maskShift], scroll: 0, now: 0))
  precondition(!gate.isPresence(.flagsChanged, flags: .maskControl, scroll: 0, now: 0),
               "Letting go of one shortcut modifier while another is held is noise")
  precondition(!gate.isPresence(.flagsChanged, flags: [], scroll: 0, now: 0))
  precondition(gate.isPresence(.flagsChanged, flags: .maskControl, scroll: 0, now: 0),
               "Pressing a modifier again after letting go is presence")
  precondition(!gate.isPresence(.flagsChanged, flags: [], scroll: 0, now: 0))
  precondition(gate.isPresence(.keyDown, flags: [], scroll: 0, now: 0), "A fresh key press is presence")
  var fresh = AwayInputGate()
  precondition(fresh.isPresence(.flagsChanged, flags: [.maskCommand, .maskShift], scroll: 0, now: 0))
  precondition(!fresh.isPresence(.flagsChanged, flags: .maskCommand, scroll: 0, now: 0))
  precondition(fresh.isPresence(.flagsChanged, flags: [.maskCommand, .maskAlternate], scroll: 0, now: 0),
               "Adding a different modifier is presence")
  var caps = AwayInputGate(heldModifiers: .maskAlphaShift)
  precondition(caps.isPresence(.flagsChanged, flags: [.maskAlphaShift, .maskShift], scroll: 0, now: 0),
               "Caps Lock in the starting state does not hide a later modifier press")
}
do {
  var gate = LockKeyGate()
  precondition(LockKeyGate.isTouchIDTap(rawType: PrivacyExtraEvent.systemDefined, subtype: 16))
  precondition(!LockKeyGate.isTouchIDTap(rawType: PrivacyExtraEvent.systemDefined, subtype: 8))
  precondition(!LockKeyGate.isTouchIDTap(rawType: PrivacyExtraEvent.systemDefined, subtype: 17))
  precondition(!LockKeyGate.isTouchIDTap(rawType: 10, subtype: 16))
  precondition(!gate.hasPending)
  precondition(gate.pollInterval == LockKeyGate.idleCheckInterval)
  precondition(gate.press(now: 10))
  precondition(gate.hasPending)
  precondition(gate.pollInterval == LockKeyGate.pendingCheckInterval)
  precondition(!gate.press(now: 10.3))
  precondition(!gate.press(now: 10.9))
  precondition(!gate.overdue(now: 11.9))
  precondition(gate.overdue(now: 12.1))
  precondition(!gate.hasPending)
  precondition(gate.pollInterval == LockKeyGate.idleCheckInterval)
  precondition(!gate.overdue(now: 15))
  precondition(gate.press(now: 20))
  precondition(gate.hasPending)
  gate.acknowledge()
  precondition(!gate.hasPending)
  precondition(gate.pollInterval == LockKeyGate.idleCheckInterval)
  precondition(!gate.overdue(now: 30))
  precondition(!gate.takePending())
  precondition(gate.press(now: 31))
  precondition(gate.takePending())
  precondition(!gate.takePending())

  var health = LockKeyHealthSchedule()
  precondition(health.due(now: 10.0))
  precondition(!health.due(now: 10.25))
  precondition(!health.due(now: 11.4))
  precondition(health.due(now: 11.5))
  precondition(!health.due(now: 12.9))
  precondition(health.due(now: 13.0))

  var results: [(Bool, Int32)] = []
  let pendingExit = LockKeys { results.append(($0, $1)) }
  precondition(pendingExit.gate.press(now: 1))
  pendingExit.finish(code: 0)
  pendingExit.finish(code: 2)
  precondition(pendingExit.ended)
  precondition(results.count == 1 && results[0] == (true, 0))

  results = []
  let ackedExit = LockKeys { results.append(($0, $1)) }
  precondition(ackedExit.gate.press(now: 1))
  ackedExit.gate.acknowledge()
  ackedExit.finish(code: 0)
  precondition(results.count == 1 && results[0] == (false, 0))

  results = []
  let idleExit = LockKeys { results.append(($0, $1)) }
  idleExit.finish(code: 2)
  precondition(results.count == 1 && results[0] == (false, 2))

  results = []
  let fallbackExit = LockKeys { results.append(($0, $1)) }
  fallbackExit.finish(code: 0, fallback: true)
  precondition(results.count == 1 && results[0] == (true, 0))
}
do {
  var health = AwayGuardHealth(lastPing: 10)
  precondition(health.lockReason(now: 39.99, callerAlive: true) == nil)
  health.lastPing = 39
  precondition(health.lockReason(now: 40, callerAlive: true) == nil)
  precondition(health.lockReason(now: 40, callerAlive: false) == "main-gone")
  precondition(health.lockReason(now: 69, callerAlive: true) == "main-timeout")
  precondition(health.needsRetry(now: 69, callerAlive: true))
  precondition(!health.needsRetry(now: 69, callerAlive: false))
  health.lastPing = 70
  precondition(!health.needsRetry(now: 71, callerAlive: true))
}
print("native away input gate passed")
