import AppKit
import Foundation

struct ViewerPreviewBox {
    let summary: String
    let x: Double?
    let y: Double?
    let width: Double?
    let height: Double?
    let highRisk: Bool
}

final class ViewerSessionModel {
    let sessionKey: String
    var label: String
    var appName: String
    var windowId: Int?
    var windowTitle: String?
    var state: String
    var cursor: CGPoint?
    var preview: ViewerPreviewBox?
    var latestFrame: NSImage?
    var windowSize: CGSize?

    init(sessionKey: String, label: String, appName: String, state: String) {
        self.sessionKey = sessionKey
        self.label = label
        self.appName = appName
        self.state = state
    }
}

final class ViewerCanvasView: NSView {
    var sessions: [ViewerSessionModel] = []
    var selectedKey: String?
    var gridMode: Bool = false

    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        NSColor(calibratedWhite: 0.10, alpha: 1.0).setFill()
        dirtyRect.fill()

        if sessions.isEmpty {
            drawEmptyState(in: bounds)
            return
        }

        if gridMode && sessions.count > 1 {
            drawGrid(in: bounds)
        } else {
            guard let active = sessions.first(where: { $0.sessionKey == selectedKey }) ?? sessions.first else { return }
            drawSession(active, in: bounds.insetBy(dx: 12, dy: 12))
        }
    }

    private func drawEmptyState(in rect: NSRect) {
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 14, weight: .medium),
            .foregroundColor: NSColor.secondaryLabelColor,
        ]
        let text = "Waiting for Computer Use session..." as NSString
        let size = text.size(withAttributes: attrs)
        text.draw(at: NSPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2), withAttributes: attrs)
    }

    private func drawGrid(in rect: NSRect) {
        let count = sessions.count
        let cols = count <= 2 ? count : 2
        let rows = Int(ceil(Double(count) / Double(cols)))
        let cellW = rect.width / CGFloat(cols)
        let cellH = rect.height / CGFloat(rows)
        for (index, session) in sessions.enumerated() {
            let col = index % cols
            let row = index / cols
            let cell = NSRect(x: CGFloat(col) * cellW + 8, y: CGFloat(row) * cellH + 8, width: cellW - 16, height: cellH - 16)
            drawSession(session, in: cell)
        }
    }

    private func drawSession(_ session: ViewerSessionModel, in rect: NSRect) {
        NSColor(calibratedWhite: 0.15, alpha: 1.0).setFill()
        let border = NSBezierPath(roundedRect: rect, xRadius: 8, yRadius: 8)
        border.fill()
        NSColor(calibratedWhite: 0.28, alpha: 1.0).setStroke()
        border.lineWidth = 1
        border.stroke()

        let headerRect = NSRect(x: rect.minX + 10, y: rect.minY + 6, width: rect.width - 20, height: 22)
        let headerText = "\(session.label) • \(session.appName.isEmpty ? "Idle" : session.appName) [\(session.state)]" as NSString
        headerText.draw(in: headerRect, withAttributes: [
            .font: NSFont.systemFont(ofSize: 12, weight: .semibold),
            .foregroundColor: stateColor(session.state),
        ])

        let contentRect = NSRect(x: rect.minX + 8, y: rect.minY + 32, width: rect.width - 16, height: max(20, rect.height - 40))
        guard let image = session.latestFrame else {
            let waiting = "Live preview will appear when window is captured" as NSString
            waiting.draw(at: NSPoint(x: contentRect.minX + 12, y: contentRect.minY + 12), withAttributes: [
                .font: NSFont.systemFont(ofSize: 12),
                .foregroundColor: NSColor.tertiaryLabelColor,
            ])
            return
        }

        let fitted = aspectFitRect(imageSize: image.size, inside: contentRect)
        image.draw(in: fitted)

        let sourceW = session.windowSize?.width ?? image.size.width
        let sourceH = session.windowSize?.height ?? image.size.height
        let scaleX = sourceW > 0 ? fitted.width / sourceW : 1.0
        let scaleY = sourceH > 0 ? fitted.height / sourceH : 1.0

        if let preview = session.preview {
            let px = fitted.minX + CGFloat(preview.x ?? 0) * scaleX
            let py = fitted.minY + CGFloat(preview.y ?? 0) * scaleY
            let pw = max(24, CGFloat(preview.width ?? 28) * scaleX)
            let ph = max(24, CGFloat(preview.height ?? 28) * scaleY)
            let highlight = NSRect(x: px - pw / 2, y: py - ph / 2, width: pw, height: ph)
            (preview.highRisk ? NSColor.systemRed : NSColor.systemOrange).setStroke()
            let path = NSBezierPath(roundedRect: highlight, xRadius: 4, yRadius: 4)
            path.lineWidth = 2.5
            path.stroke()
            drawBadge(text: preview.summary, at: NSPoint(x: highlight.minX, y: max(fitted.minY, highlight.minY - 22)), color: preview.highRisk ? .systemRed : .systemOrange)
        }

        if let cursor = session.cursor {
            let cx = fitted.minX + cursor.x * scaleX
            let cy = fitted.minY + cursor.y * scaleY
            let dot = NSRect(x: cx - 5, y: cy - 5, width: 10, height: 10)
            NSColor.systemBlue.setFill()
            NSBezierPath(ovalIn: dot).fill()
            NSColor.white.setStroke()
            NSBezierPath(ovalIn: dot).stroke()
            drawBadge(text: session.label, at: NSPoint(x: cx + 8, y: cy + 6), color: .systemBlue)
        }
    }

    private func drawBadge(text: String, at origin: NSPoint, color: NSColor) {
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
            .foregroundColor: NSColor.white,
        ]
        let ns = text as NSString
        let size = ns.size(withAttributes: attrs)
        let pill = NSRect(x: origin.x, y: origin.y, width: min(260, size.width + 12), height: size.height + 4)
        color.withAlphaComponent(0.92).setFill()
        NSBezierPath(roundedRect: pill, xRadius: 6, yRadius: 6).fill()
        ns.draw(in: pill.insetBy(dx: 6, dy: 2), withAttributes: attrs)
    }

    private func aspectFitRect(imageSize: CGSize, inside rect: NSRect) -> NSRect {
        guard imageSize.width > 0, imageSize.height > 0 else { return rect }
        let ratio = min(rect.width / imageSize.width, rect.height / imageSize.height)
        let w = imageSize.width * ratio
        let h = imageSize.height * ratio
        return NSRect(x: rect.minX + (rect.width - w) / 2, y: rect.minY + (rect.height - h) / 2, width: w, height: h)
    }

    private func stateColor(_ state: String) -> NSColor {
        switch state {
        case "awaiting_approval": return .systemOrange
        case "taken_over": return .systemYellow
        case "stopped": return .systemRed
        default: return .systemGreen
        }
    }
}

final class ViewerWindowController: NSObject, NSWindowDelegate, NSTableViewDataSource, NSTableViewDelegate {
    private var window: NSWindow?
    private let tableView = NSTableView()
    private let canvasView = ViewerCanvasView()
    private let takeoverButton = NSButton(title: "Take control", target: nil, action: nil)
    private let modeButton = NSButton(title: "Grid", target: nil, action: nil)
    private let stopButton = NSButton(title: "Stop all", target: nil, action: nil)
    private var sessions: [ViewerSessionModel] = []
    private var selectedKey: String?
    private let capture: ScreenCaptureManager
    private let emitEvent: (String, [String: Any]) -> Void
    private var keyMonitor: Any?

    init(capture: ScreenCaptureManager, emitEvent: @escaping (String, [String: Any]) -> Void) {
        self.capture = capture
        self.emitEvent = emitEvent
        super.init()
    }

    func openWindow() {
        if let existing = window {
            existing.makeKeyAndOrderFront(nil)
            return
        }
        let win = NSWindow(
            contentRect: NSRect(x: 120, y: 120, width: 1080, height: 700),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "MomongaCode Computer Use"
        win.isReleasedWhenClosed = false
        win.delegate = self

        let root = NSView(frame: win.contentView?.bounds ?? .zero)
        root.autoresizingMask = [.width, .height]

        let toolbar = NSStackView()
        toolbar.orientation = .horizontal
        toolbar.spacing = 8
        toolbar.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
        toolbar.translatesAutoresizingMaskIntoConstraints = false

        takeoverButton.target = self
        takeoverButton.action = #selector(onTakeoverClicked)
        modeButton.target = self
        modeButton.action = #selector(onToggleModeClicked)
        stopButton.target = self
        stopButton.action = #selector(onStopAllClicked)
        stopButton.bezelColor = .systemRed

        let titleLabel = NSTextField(labelWithString: "Live Desktop Sessions")
        titleLabel.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        toolbar.addArrangedSubview(titleLabel)
        toolbar.addArrangedSubview(NSView())
        toolbar.addArrangedSubview(modeButton)
        toolbar.addArrangedSubview(takeoverButton)
        toolbar.addArrangedSubview(stopButton)

        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("SessionColumn"))
        column.title = "Agents"
        column.width = 210
        tableView.addTableColumn(column)
        tableView.headerView = nil
        tableView.dataSource = self
        tableView.delegate = self
        let scroll = NSScrollView()
        scroll.documentView = tableView
        scroll.hasVerticalScroller = true
        scroll.translatesAutoresizingMaskIntoConstraints = false

        canvasView.translatesAutoresizingMaskIntoConstraints = false

        root.addSubview(toolbar)
        root.addSubview(scroll)
        root.addSubview(canvasView)

        NSLayoutConstraint.activate([
            toolbar.topAnchor.constraint(equalTo: root.topAnchor),
            toolbar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            toolbar.heightAnchor.constraint(equalToConstant: 42),

            scroll.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            scroll.widthAnchor.constraint(equalToConstant: 230),

            canvasView.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            canvasView.leadingAnchor.constraint(equalTo: scroll.trailingAnchor),
            canvasView.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            canvasView.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        ])

        win.contentView = root
        win.makeKeyAndOrderFront(nil)
        self.window = win
        if keyMonitor == nil {
            keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard let self = self, self.window?.isKeyWindow == true, event.keyCode == 53 else {
                    return event
                }
                self.onStopAllClicked()
                return nil
            }
        }
        refreshUI()
    }

    func closeWindow() {
        capture.stopAllStreams()
        window?.close()
    }

    func upsertSession(
        sessionKey: String,
        label: String,
        appName: String,
        windowId: Int?,
        windowTitle: String?,
        state: String,
        windowSize: CGSize?
    ) {
        let model: ViewerSessionModel
        if let existing = sessions.first(where: { $0.sessionKey == sessionKey }) {
            model = existing
            model.label = label
            if !appName.isEmpty { model.appName = appName }
            if let windowId = windowId { model.windowId = windowId }
            if let windowTitle = windowTitle { model.windowTitle = windowTitle }
            model.state = state
            if let size = windowSize { model.windowSize = size }
        } else {
            model = ViewerSessionModel(sessionKey: sessionKey, label: label, appName: appName, state: state)
            model.windowId = windowId
            model.windowTitle = windowTitle
            model.windowSize = windowSize
            sessions.append(model)
            if selectedKey == nil { selectedKey = sessionKey }
        }
        if let wid = model.windowId {
            capture.ensureStream(windowId: wid) { [weak self] capturedWid, image in
                self?.updateFrame(windowId: capturedWid, image: image)
            }
        }
        refreshUI()
    }

    func updateCursor(sessionKey: String, x: Double, y: Double, windowId: Int?, windowSize: CGSize?) {
        guard let model = sessions.first(where: { $0.sessionKey == sessionKey }) else { return }
        if let windowId = windowId { model.windowId = windowId }
        if let size = windowSize { model.windowSize = size }
        model.cursor = CGPoint(x: x, y: y)
        refreshUI()
    }

    func setPreview(sessionKey: String, label: String, appName: String, windowId: Int, summary: String, x: Double?, y: Double?, width: Double?, height: Double?, highRisk: Bool, windowSize: CGSize?) {
        upsertSession(sessionKey: sessionKey, label: label, appName: appName, windowId: windowId, windowTitle: nil, state: "awaiting_approval", windowSize: windowSize)
        if let model = sessions.first(where: { $0.sessionKey == sessionKey }) {
            model.preview = ViewerPreviewBox(summary: summary, x: x, y: y, width: width, height: height, highRisk: highRisk)
            refreshUI()
        }
    }

    func clearPreview(sessionKey: String) {
        if let model = sessions.first(where: { $0.sessionKey == sessionKey }) {
            model.preview = nil
            if model.state == "awaiting_approval" { model.state = "active" }
            refreshUI()
        }
    }

    private func updateFrame(windowId: Int, image: NSImage) {
        var updated = false
        for session in sessions where session.windowId == windowId {
            session.latestFrame = image
            updated = true
        }
        if updated { canvasView.needsDisplay = true }
    }

    private func refreshUI() {
        tableView.reloadData()
        canvasView.sessions = sessions
        canvasView.selectedKey = selectedKey ?? sessions.first?.sessionKey
        if let selected = sessions.first(where: { $0.sessionKey == canvasView.selectedKey }) {
            takeoverButton.title = selected.state == "taken_over" ? "Resume" : "Take control"
            takeoverButton.isEnabled = selected.state != "stopped"
        } else {
            takeoverButton.title = "Take control"
            takeoverButton.isEnabled = false
        }
        modeButton.title = canvasView.gridMode ? "Single" : "Grid"
        canvasView.needsDisplay = true
    }

    @objc private func onTakeoverClicked() {
        let key = selectedKey ?? sessions.first?.sessionKey
        guard let key = key, let selected = sessions.first(where: { $0.sessionKey == key }) else { return }
        if selected.state == "taken_over" {
            emitEvent("viewer.resume", ["sessionKey": key])
        } else {
            emitEvent("viewer.takeover", ["sessionKey": key])
        }
    }

    @objc private func onToggleModeClicked() {
        canvasView.gridMode.toggle()
        refreshUI()
    }

    @objc private func onStopAllClicked() {
        emitEvent("viewer.stopAll", [:])
    }

    func windowWillClose(_ notification: Notification) {
        capture.stopAllStreams()
        if let monitor = keyMonitor {
            NSEvent.removeMonitor(monitor)
            keyMonitor = nil
        }
        emitEvent("viewer.closed", [:])
    }

    func numberOfRows(in tableView: NSTableView) -> Int {
        sessions.count
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let session = sessions[row]
        let cell = NSTextField(labelWithString: "\(session.label): \(session.appName.isEmpty ? "Idle" : session.appName) [\(session.state)]")
        cell.lineBreakMode = .byTruncatingTail
        cell.font = NSFont.systemFont(ofSize: 12)
        return cell
    }

    func tableViewSelectionDidChange(_ notification: Notification) {
        let row = tableView.selectedRow
        if row >= 0 && row < sessions.count {
            selectedKey = sessions[row].sessionKey
            refreshUI()
        }
    }
}
