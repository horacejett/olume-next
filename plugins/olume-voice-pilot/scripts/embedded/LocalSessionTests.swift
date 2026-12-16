// 沿用 Freefall GuideTests 的离线会话与 RecordingPoster，禁止真实屏幕、输入与网络。
import Foundation
import Testing
@testable import FreefallClient
@testable import FreefallCore

@MainActor @Suite struct LocalSessionTests {
    let display = DisplayGeometry(id: 1, x: 100, y: 50, widthPt: 500, heightPt: 250, scale: 2)

    func make(_ mode: InputMode = .drive) -> ClientSession {
        var config = SessionConfig()
        config.captureEnabled = false
        config.mode = mode
        config.driveConsent = mode == .drive
        config.captureMode = .app
        config.targetApp = "Fixture"
        config.capture.expectedProcess = ProcessIdentity.of(getpid())
        config.staleMs = 0
        let session = ClientSession(config: config, poster: RecordingPoster())
        session.embeddedReadElements = { _ in [] }
        session.embeddedBeforeExecute = { _, _, _ in nil }
        return session
    }

    func frame(_ seq: UInt32, changed: [Int]? = nil) -> CapturedFrame {
        CapturedFrame(jpeg: Data(), seq: seq, ts: -1, width: 1000, height: 500, display: display,
                      changedRect: changed)
    }

    // 只准备上游 refreshElements 要求的进程身份，不调用 SCStream.startCapture。
    func bind(_ session: ClientSession) {
        let capture = ScreenCapturer(options: session.configCapture(), clock: session.clock) { _ in }
        capture.bound = ProcessIdentity.of(getpid())
        session.capturer = capture
    }

    @Test func localConnectionOwnsNoSocketAndPreservesUpstreamCommandPath() async {
        let session = make()
        defer { session.close() }
        var results = [ExecOutcome]()
        session.events.commandDone = { _, out in results.append(out) }
        session.startEmbedded { _ in Issue.record("unexpected failure") }
        #expect(session.connection.isOpen && session.connection.task == nil)
        #expect(session.tap == nil && session.stateTimer == nil && session.appObservers.isEmpty)
        #expect(!session.submitEmbedded("move 20 10", id: "missing", seq: 1, table: nil))
        session.sendFrame(frame(1))
        #expect(session.submitEmbedded("move 20 10", id: "m", seq: 1, table: nil))
        await GuideTests().waitUntil { results.count == 1 }
        #expect(results.first?.ok == true && session.executor.postedCount == 1)
        #expect((session.executor.poster as? RecordingPoster)?.log.first?.0.kind == .mouseMove)
        session.sendFrame(frame(2, changed: [18, 9, 10, 20]))
        #expect(session.submitEmbedded("click 20 10", id: "old", seq: 1, table: nil))
        #expect(results.last?.error == "stale_target" && session.executor.postedCount == 1)
        #expect(!session.submitEmbedded(#"open "Finder""#, id: "app", seq: 2, table: nil))
        #expect(!session.submitEmbedded("copy 2 2 30 30", id: "copy", seq: 2, table: nil))
    }

    @Test func slowReplyCannotUseAnEvictedMapping() {
        let session = make()
        defer { session.close() }
        session.startEmbedded { _ in Issue.record("unexpected failure") }
        for seq: UInt32 in 1...65 { session.sendFrame(frame(seq)) }
        #expect(session.embeddedFrameExpired(1))
        #expect(!session.embeddedFrameExpired(65))
        #expect(!session.submitEmbedded("click 20 10", id: "late", seq: 1, table: nil))
        #expect(session.executor.postedCount == 0)
    }

    @Test func elementAndTypeCommandsRequireSameWindowAndNoKeyboardFallback() async {
        let session = make()
        defer { session.close() }
        let info = AXElementInfo(role: "AXTextField", x: 4, y: 5, w: 20, h: 8, n: 1)
        let snap = ElementSnapshot(role: info.role, name: "", frame: [102, 53, 10, 4], enabled: true, pid: getpid())
        let node = AXNode.application(pid: getpid())
        let row = ElementEntry(info: info, actionable: true, snapshot: snap, ref: node)
        var tables = [String]()
        var results = [ExecOutcome]()
        session.embeddedReadElements = { _ in [row] }
        session.embeddedElements = { _, table, _ in tables.append(table) }
        session.events.commandDone = { _, out in results.append(out) }
        session.startEmbedded { _ in Issue.record("unexpected failure") }
        bind(session)
        session.sendFrame(frame(1))
        await GuideTests().waitUntil { tables.count == 1 }
        session.sendFrame(frame(2))
        await GuideTests().waitUntil { tables.count == 2 }
        #expect(tables == ["e1", "e1"])
        let line = #"type #1 "测试""#
        #expect(!session.submitEmbedded(line, id: "a", seq: 2, table: "wrong"))
        #expect(session.submitEmbedded(line, id: "b", seq: 2, table: "e1"))
        await GuideTests().waitUntil { results.count == 1 }
        #expect(results.first?.ok == false && session.executor.postedCount == 0)
        session.embeddedBeforeExecute = { _, _, current in
            ExecOutcome(ok: current?.element == node.element, via: "verified")
        }
        #expect(session.submitEmbedded(line, id: "c", seq: 2, table: "e1"))
        await GuideTests().waitUntil { results.count == 2 }
        #expect(results.last?.ok == true && results.last?.via == "verified")
        var replaced = row
        replaced.ref = .systemWide
        session.publishTable(seq: 2, mapping: frame(2).mapping, entries: [replaced], truncated: false)
        #expect(tables.last == "e2")
        #expect(!session.submitEmbedded(line, id: "d", seq: 1, table: "e1"))
        #expect(session.executor.postedCount == 0)
    }

    @Test func noReaderOrChangedProcessCannotOpenSession() {
        let invalid = make()
        invalid.embeddedReadElements = nil
        var errors = 0
        invalid.startEmbedded { _ in errors += 1 }
        #expect(errors == 1 && !invalid.connection.isOpen)
        var config = invalid.config
        config.capture.expectedProcess?.startSec -= 1
        let reused = ClientSession(config: config, poster: RecordingPoster())
        reused.embeddedReadElements = { _ in [] }
        reused.startEmbedded { _ in errors += 1 }
        #expect(errors == 2 && !reused.connection.isOpen)
        config.capture.expectedProcess = ProcessIdentity.of(getpid())
        config.captureMode = .screen
        let unsafe = ClientSession(config: config, poster: RecordingPoster())
        unsafe.embeddedReadElements = { _ in [] }
        unsafe.startEmbedded { _ in errors += 1 }
        #expect(errors == 3 && !unsafe.connection.isOpen)
    }

    @Test func failedReadDropsOnlyThatFrameAndAdvancesToNewestPending() async {
        let session = make()
        defer { session.close() }
        var paired = [UInt32]()
        session.embeddedReadElements = { _ in throw CancellationError() }
        session.embeddedElements = { seq, _, _ in paired.append(seq) }
        session.startEmbedded { _ in Issue.record("不应停止会话") }
        bind(session)
        session.sendFrame(frame(1))
        session.embeddedReadElements = { _ in [] }
        session.sendFrame(frame(2))
        session.sendFrame(frame(3))
        await GuideTests().waitUntil { paired == [3] }
        #expect(paired == [3] && session.connection.isOpen && !session.stopped)
        #expect(!session.readingElements && session.pendingElements == nil)
        #expect(session.embeddedTables[1] == nil && session.embeddedTables[2] == nil)
    }

    @Test func plainUnicodeRequiresForegroundAndHostVerification() async {
        let session = make()
        let background = make(.background)
        defer { session.close(); background.close() }
        var results = [ExecOutcome]()
        session.events.commandDone = { _, out in results.append(out) }
        session.startEmbedded { _ in Issue.record("unexpected failure") }
        session.sendFrame(frame(1))
        let mapping = frame(1).mapping
        let command = Command.type(text: "中文")
        session.embeddedBeforeExecute = nil
        #expect(session.checkEmbedded(command, mapping, nil)?.ok == false)
        session.embeddedBeforeExecute = { _, _, _ in ExecOutcome(ok: false, via: "none") }
        #expect(session.checkEmbedded(command, mapping, nil)?.ok == false)
        session.embeddedBeforeExecute = { _, _, _ in nil }
        background.startEmbedded { _ in Issue.record("unexpected failure") }
        #expect(background.checkEmbedded(command, mapping, nil)?.ok == false)
        #expect(session.submitEmbedded(#"type "中文""#, id: "unicode", seq: 1, table: nil))
        await GuideTests().waitUntil { results.count == 1 }
        #expect(results.first?.ok == true && session.executor.postedCount == 1)
        let event = (session.executor.poster as? RecordingPoster)?.log.first?.0
        #expect(event?.kind == .unicode && event?.text == "中文")
    }

    @Test func closeRevokesDelayedCommandsAndGuideCannotMutate() async throws {
        let session = make(.guide)
        var replies = 0
        session.events.commandDone = { _, _ in replies += 1 }
        session.startEmbedded { _ in Issue.record("unexpected failure") }
        session.sendFrame(frame(1))
        #expect(!session.submitEmbedded("click 2 2", id: "click", seq: 1, table: nil))
        #expect(session.submitEmbedded("wait 20", id: "wait", seq: 1, table: nil))
        session.close()
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(replies == 0 && session.executor.postedCount == 0)
        #expect(!session.submitEmbedded("point 2 2", id: "after", seq: 1, table: nil))
    }
}
