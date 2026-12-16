// 适配 Freefall v0.2.0（e92774592，MIT，见 vendor/freefall/LICENSE）。
// 只替换会话的传输边界。插件用本机管道连接 Brain，沿用 ClientSession 的采集、表、队列、执行和停止流程。
import Foundation
import FreefallCore

extension ClientSession {
    /// 只能在主线程启动一次。嵌入模式不连接 WebSocket，不安装第二份全局输入监听。
    public func startEmbedded(onError: @escaping (String) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        guard !stopped, !connection.embedded, !connection.isOpen, connection.task == nil,
              config.isPrivate, let target = config.targetApp, !target.isEmpty,
              configCapture().targetApp == target, let owner = config.capture.expectedProcess,
              owner.pid > 0, ProcessIdentity.stillBound(owner, current: .of(owner.pid)),
              config.capture.heartbeat.isFinite, config.capture.heartbeat > 0, !config.blankFrames,
              embeddedReadElements != nil else {
            onError("无法绑定所选应用，请重新选择。")
            return
        }
        connection.embedded = true
        embeddedError = onError
        start()
    }

    public func embeddedFrameExpired(_ seq: UInt32) -> Bool {
        connection.embedded && connection.isOpen && !stopped && frames[seq] == nil
    }

    /// 仅提交宿主已按该帧审核的一条指令，结果仍由上游 events.commandDone 返回。
    public func submitEmbedded(_ line: String, id: String, seq: UInt32, table: String?) -> Bool {
        dispatchPrecondition(condition: .onQueue(.main))
        guard connection.embedded, connection.isOpen, !stopped, !busy, !id.isEmpty,
              let frame = frames[seq], frame == latest,
              let command = CommandParser.parse(line, width: frame.shotW, height: frame.shotH)?.command,
              config.mode != .guide || command.isGuideSafe else { return false }
        // 这些指令会改变窗口边界、剪贴板或跨指令持有按键。
        switch command {
        case .open, .copyRegion, .hold, .holdMouse, .release, .releaseMouse: return false
        default: break
        }
        var ref: WireCommand.ElementRef?
        if let n = command.element {
            guard let table, embeddedTables[seq] == table, tables.latest == table,
                  tables.lookup(table: table, n: n) != nil else { return false }
            ref = .init(table: table, n: n)
        }
        let wire = WireCommand(cmdID: id, line: line, frameSeq: seq, mode: config.mode.rawValue,
                               element: ref, axOnly: true)
        guard let data = try? JSONValue.from(CommandsEvent(cmds: [wire])) else { return false }
        handle(Envelope(type: EventType.commands, ts: clock.now(), data: data))
        return true
    }

    /// 由上游执行队列调用，不能同步回到主线程。仅前台已核验的普通输入可由上游发送 Unicode 事件。
    func checkEmbedded(_ command: Command, _ mapping: Mapping?, _ node: AXNode?) -> ExecOutcome? {
        guard connection.embedded, config.mode == .drive || config.mode == .background else { return nil }
        let refused = ExecOutcome(ok: false, error: "stale_target", via: "none")
        guard let mapping, let verify = embeddedBeforeExecute else { return refused }
        if let result = verify(command, mapping, node) { return result }
        switch command {
        case .type where config.mode != .drive, .typeElement: return refused
        default: return nil
        }
    }

    /// 同名同位置的控件可能已经被应用替换，不允许旧编号指向新实例。
    func sameEmbeddedRefs(_ previous: [ElementEntry<AXNode>], _ next: [ElementEntry<AXNode>]) -> Bool {
        zip(previous, next).allSatisfy { $0.ref.element == $1.ref.element && $0.snapshot == $1.snapshot }
    }

    func publishEmbedded(_ seq: UInt32, _ id: String, _ rows: [ElementEntry<AXNode>]) {
        guard frames[seq] != nil else { return }
        embeddedTables = embeddedTables.filter { frames[$0.key] != nil }
        embeddedTables[seq] = id
        embeddedElements?(seq, id, rows)
    }

    func failEmbedded(_ message: String) {
        guard connection.isOpen, let report = embeddedError else { return }
        close()
        report(message)
    }

    func detachEmbedded() {
        embeddedError = nil
        embeddedElements = nil
        embeddedReadElements = nil
        embeddedBeforeExecute = nil
        embeddedTables.removeAll()
        pendingElements = nil
        lastTable = nil
        tables.removeAll()
        events = SessionEvents()
    }
}
