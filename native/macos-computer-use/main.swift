import AppKit
import Darwin
import Foundation

Darwin.signal(SIGPIPE, SIG_IGN)

struct DoctorReport: Codable {
    let supported: Bool
    let platform: String
    let helperAvailable: Bool
    let accessibility: String
    let screenRecording: String
    let appPath: String?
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
    private let inputHandle: FileHandle
    private let outputHandle: FileHandle
    private let helloToken: String?
    private let writeQueue = DispatchQueue(label: "com.momonga.computer-use.stdout")
    private let encoder = JSONEncoder()

    init(
        inputHandle: FileHandle = FileHandle.standardInput,
        outputHandle: FileHandle = FileHandle.standardOutput,
        helloToken: String? = nil
    ) {
        self.inputHandle = inputHandle
        self.outputHandle = outputHandle
        self.helloToken = helloToken
        var emitRef: ((String, [String: Any]) -> Void)?
        self.viewer = ViewerWindowController(capture: capture) { method, params in
            emitRef?(method, params)
        }
        emitRef = { [weak self] method, params in
            self?.sendNotification(method: method, params: params)
        }
    }

    func buildDoctorReport(prompt: Bool = false) -> DoctorReport {
        if prompt {
            if !accessibility.isAccessibilityGranted() {
                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                _ = AXIsProcessTrustedWithOptions(options)
            }
            if !capture.isScreenCaptureGranted() {
                _ = CGRequestScreenCaptureAccess()
            }
        }
        let axGranted = accessibility.isAccessibilityGranted()
        let scGranted = capture.isScreenCaptureGranted()
        let isAppBundle = Bundle.main.bundleURL.pathExtension == "app"
        let appPath = isAppBundle ? Bundle.main.bundlePath : nil
        var missing: [String] = []
        if !axGranted { missing.append("Device Control & Data Access (Accessibility)") }
        if !scGranted { missing.append("Screen & System Audio Recording") }
        let guidance: String?
        if missing.isEmpty {
            guidance = nil
        } else if isAppBundle {
            guidance = "Run /computer-use doctor --request to register Momonga Computer Use in System Settings > Privacy & Security, enable it under Device Control & Data Access and Screen & System Audio Recording, then run /computer-use doctor again."
        } else {
            guidance = "Grant \(missing.joined(separator: " and ")) permission to your terminal app in System Settings > Privacy & Security, then restart both your terminal app and Momonga daemon (momonga daemon stop)."
        }
        return DoctorReport(
            supported: true,
            platform: "darwin",
            helperAvailable: true,
            accessibility: axGranted ? "granted" : "denied",
            screenRecording: scGranted ? "granted" : "denied",
            appPath: appPath,
            reason: missing.isEmpty ? nil : "Missing macOS permissions: \(missing.joined(separator: ", "))",
            guidance: guidance
        )
    }

    func start() {
        if let token = helloToken {
            sendNotification(method: "helper.hello", params: ["token": token, "pid": Int(getpid())])
        }
        let handle = inputHandle
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            while true {
                let chunk = handle.availableData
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
            let method = obj["method"] as? String
        else { return }
        if method == "helper.shutdown" {
            DispatchQueue.main.async {
                NSApplication.shared.terminate(nil)
            }
            return
        }
        guard let id = obj["id"] else { return }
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
            let prompt = (params["prompt"] as? Bool) ?? false
            return try toJsonObject(buildDoctorReport(prompt: prompt))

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
        let handle = outputHandle
        writeQueue.async {
            guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
            data.append(0x0A)
            try? handle.write(contentsOf: data)
        }
    }
}

private func connectUnixSocket(path: String) throws -> FileHandle {
    let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    if fd < 0 {
        throw ComputerUseHelperError.message("Failed to create UNIX socket: errno \(errno)")
    }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count < maxLen else {
        Darwin.close(fd)
        throw ComputerUseHelperError.message("UNIX socket path too long: \(pathBytes.count) bytes")
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { buf in
        for (index, byte) in pathBytes.enumerated() {
            buf[index] = byte
        }
        buf[pathBytes.count] = 0
    }
    let pathOffset = MemoryLayout.offset(of: \sockaddr_un.sun_path) ?? 2
    let addrLen = socklen_t(pathOffset + pathBytes.count + 1)
    addr.sun_len = UInt8(addrLen)
    let rc = withUnsafePointer(to: &addr) { ptr in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
            Darwin.connect(fd, saPtr, addrLen)
        }
    }
    if rc != 0 {
        let code = errno
        Darwin.close(fd)
        throw ComputerUseHelperError.message("Failed to connect UNIX socket \(path): errno \(code)")
    }
    return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
}

private func argumentValue(_ flag: String) -> String? {
    let args = CommandLine.arguments
    guard let index = args.firstIndex(of: flag), index + 1 < args.count else { return nil }
    return args[index + 1]
}

if let iconPath = argumentValue("--write-icon") {
    try writeAppIconIcns(to: iconPath)
    exit(0)
}

if CommandLine.arguments.contains("--self-test") {
    let server = JsonRpcServer()
    let report = server.buildDoctorReport()
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let data = try encoder.encode(report)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
    exit(0)
}

let server: JsonRpcServer
if let socketPath = argumentValue("--socket") {
    var helloToken: String?
    if let tokenFile = argumentValue("--token-file") {
        let raw = try String(contentsOfFile: tokenFile, encoding: .utf8)
        helloToken = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        try? FileManager.default.removeItem(atPath: tokenFile)
    }
    let handle = try connectUnixSocket(path: socketPath)
    server = JsonRpcServer(inputHandle: handle, outputHandle: handle, helloToken: helloToken)
} else {
    server = JsonRpcServer()
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
server.start()
app.run()
