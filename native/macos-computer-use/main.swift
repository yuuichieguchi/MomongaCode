import AppKit
import Foundation

struct DoctorReport: Codable {
    let supported: Bool
    let platform: String
    let helperAvailable: Bool
    let accessibility: String
    let screenRecording: String
    let reason: String?
    let guidance: String?
}

struct ObserveDriverResult: Codable {
    let windows: [WindowInfo]
    let window: WindowInfo?
    let axTree: [AxNode]?
    let screenshot: CapturedScreenshot?
    let note: String?
}

final class JsonRpcServer {
    private let accessibility = AccessibilityController()
    private let capture = ScreenCaptureManager()
    private let viewer: ViewerWindowController
    private let writeQueue = DispatchQueue(label: "com.momonga.computer-use.stdout")
    private let encoder = JSONEncoder()

    init() {
        var emitRef: ((String, [String: Any]) -> Void)?
        self.viewer = ViewerWindowController(capture: capture) { method, params in
            emitRef?(method, params)
        }
        emitRef = { [weak self] method, params in
            self?.sendNotification(method: method, params: params)
        }
    }

    func buildDoctorReport() -> DoctorReport {
        let axGranted = accessibility.isAccessibilityGranted()
        let scGranted = capture.isScreenCaptureGranted()
        var missing: [String] = []
        if !axGranted { missing.append("Device Control & Data Access (Accessibility)") }
        if !scGranted { missing.append("Screen & System Audio Recording") }
        let guidance = missing.isEmpty
            ? nil
            : "Grant \(missing.joined(separator: " and ")) permission to your terminal app in System Settings > Privacy & Security, then restart both your terminal app and Momonga daemon (momonga daemon stop)."
        return DoctorReport(
            supported: true,
            platform: "darwin",
            helperAvailable: true,
            accessibility: axGranted ? "granted" : "denied",
            screenRecording: scGranted ? "granted" : "denied",
            reason: missing.isEmpty ? nil : "Missing macOS permissions: \(missing.joined(separator: ", "))",
            guidance: guidance
        )
    }

    func start() {
        let stdinHandle = FileHandle.standardInput
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            while true {
                let chunk = stdinHandle.availableData
                if chunk.isEmpty {
                    DispatchQueue.main.async {
                        NSApplication.shared.terminate(nil)
                    }
                    return
                }
                buffer.append(chunk)
                while let newlineIndex = buffer.firstIndex(of: 0x0A) {
                    let lineData = buffer.subdata(in: 0..<newlineIndex)
                    buffer.removeSubrange(0...newlineIndex)
                    if let line = String(data: lineData, encoding: .utf8), !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        self?.handleLine(line)
                    }
                }
            }
        }
    }

    private func handleLine(_ line: String) {
        guard
            let data = line.data(using: .utf8),
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let id = obj["id"],
            let method = obj["method"] as? String
        else { return }
        let params = (obj["params"] as? [String: Any]) ?? [:]
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            do {
                let result = try self.dispatch(method: method, params: params)
                self.sendResult(id: id, result: result)
            } catch {
                self.sendError(id: id, message: error.localizedDescription)
            }
        }
    }

    private func dispatch(method: String, params: [String: Any]) throws -> Any {
        switch method {
        case "doctor":
            return try toJsonObject(buildDoctorReport())

        case "windows.list":
            return try toJsonObject(accessibility.listWindows())

        case "observe":
            let sessionKey = (params["sessionKey"] as? String) ?? "default"
            let label = (params["label"] as? String) ?? "Agent"
            let windowId = params["windowId"] as? Int
            let appName = params["appName"] as? String
            let includeScreenshot = (params["includeScreenshot"] as? Bool) ?? true
            let maxDepth = (params["maxDepth"] as? Int) ?? 4
            let inspected = try accessibility.inspectWindow(windowId: windowId, appName: appName, maxDepth: maxDepth)
            var screenshot: CapturedScreenshot?
            var note: String?
            if includeScreenshot {
                do {
                    screenshot = try capture.captureWindowScreenshot(windowId: inspected.window.windowId)
                } catch {
                    note = error.localizedDescription
                }
            }
            viewer.upsertSession(
                sessionKey: sessionKey,
                label: label,
                appName: inspected.window.appName,
                windowId: inspected.window.windowId,
                windowTitle: inspected.window.title,
                state: "active",
                windowSize: CGSize(width: inspected.window.bounds.width, height: inspected.window.bounds.height)
            )
            let result = ObserveDriverResult(
                windows: [inspected.window],
                window: inspected.window,
                axTree: inspected.axTree,
                screenshot: screenshot,
                note: note
            )
            return try toJsonObject(result)

        case "act":
            let sessionKey = (params["sessionKey"] as? String) ?? "default"
            let label = (params["label"] as? String) ?? "Agent"
            let input = (params["input"] as? [String: Any]) ?? [:]
            let result = try accessibility.performAct(params: input)
            let winSize: CGSize? = result.windowId.flatMap { wid in
                accessibility.listWindows().first(where: { $0.windowId == wid }).map { CGSize(width: $0.bounds.width, height: $0.bounds.height) }
            }
            viewer.upsertSession(
                sessionKey: sessionKey,
                label: label,
                appName: result.appName,
                windowId: result.windowId,
                windowTitle: result.windowTitle,
                state: "active",
                windowSize: winSize
            )
            if let cursor = result.cursor, let cx = cursor["x"], let cy = cursor["y"] {
                viewer.updateCursor(sessionKey: sessionKey, x: cx, y: cy, windowId: result.windowId, windowSize: winSize)
            }
            return try toJsonObject(result)

        case "viewer.open":
            viewer.openWindow()
            return NSNull()

        case "viewer.close":
            viewer.closeWindow()
            return NSNull()

        case "viewer.updateSession":
            let sessionKey = (params["sessionKey"] as? String) ?? "default"
            let label = (params["label"] as? String) ?? "Agent"
            let appName = (params["appName"] as? String) ?? ""
            let windowId = params["windowId"] as? Int
            let windowTitle = params["windowTitle"] as? String
            let state = (params["state"] as? String) ?? "active"
            let winSize: CGSize? = windowId.flatMap { wid in
                accessibility.listWindows().first(where: { $0.windowId == wid }).map { CGSize(width: $0.bounds.width, height: $0.bounds.height) }
            }
            viewer.upsertSession(
                sessionKey: sessionKey,
                label: label,
                appName: appName,
                windowId: windowId,
                windowTitle: windowTitle,
                state: state,
                windowSize: winSize
            )
            return NSNull()

        case "viewer.preview":
            let sessionKey = (params["sessionKey"] as? String) ?? "default"
            let label = (params["label"] as? String) ?? "Agent"
            let appName = (params["appName"] as? String) ?? ""
            let windowId = (params["windowId"] as? Int) ?? 0
            let summary = (params["summary"] as? String) ?? "Pending action"
            let x = (params["x"] as? NSNumber)?.doubleValue
            let y = (params["y"] as? NSNumber)?.doubleValue
            let width = (params["width"] as? NSNumber)?.doubleValue
            let height = (params["height"] as? NSNumber)?.doubleValue
            let highRisk = (params["highRisk"] as? Bool) ?? false
            let winSize = accessibility.listWindows().first(where: { $0.windowId == windowId }).map { CGSize(width: $0.bounds.width, height: $0.bounds.height) }
            viewer.setPreview(sessionKey: sessionKey, label: label, appName: appName, windowId: windowId, summary: summary, x: x, y: y, width: width, height: height, highRisk: highRisk, windowSize: winSize)
            return NSNull()

        case "viewer.clearPreview":
            if let sessionKey = params["sessionKey"] as? String {
                viewer.clearPreview(sessionKey: sessionKey)
            }
            return NSNull()

        case "window.focus":
            if let windowId = params["windowId"] as? Int {
                try accessibility.focusWindow(windowId: windowId)
            }
            return NSNull()

        default:
            throw ComputerUseHelperError.message("Unknown method \(method)")
        }
    }

    private func toJsonObject<T: Encodable>(_ value: T) throws -> Any {
        let data = try encoder.encode(value)
        return try JSONSerialization.jsonObject(with: data)
    }

    private func sendResult(id: Any, result: Any) {
        writeJson(["jsonrpc": "2.0", "id": id, "result": result])
    }

    private func sendError(id: Any, message: String) {
        writeJson(["jsonrpc": "2.0", "id": id, "error": ["code": -32000, "message": message]])
    }

    private func sendNotification(method: String, params: [String: Any]) {
        writeJson(["jsonrpc": "2.0", "method": method, "params": params])
    }

    private func writeJson(_ object: [String: Any]) {
        writeQueue.async {
            guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
            data.append(0x0A)
            FileHandle.standardOutput.write(data)
        }
    }
}

let server = JsonRpcServer()
if CommandLine.arguments.contains("--self-test") {
    let report = server.buildDoctorReport()
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let data = try encoder.encode(report)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
server.start()
app.run()
