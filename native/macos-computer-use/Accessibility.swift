import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct WindowBounds: Codable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct WindowInfo: Codable {
    let windowId: Int
    let appName: String
    let bundleId: String?
    let pid: Int32
    let title: String
    let bounds: WindowBounds
    let minimized: Bool
    let onScreen: Bool
}

struct AxNode: Codable {
    let path: String
    let role: String
    let title: String?
    let label: String?
    let value: String?
    let enabled: Bool
    let focused: Bool?
    let frame: WindowBounds?
    let actions: [String]
    let children: [AxNode]?
}

struct ActDriverResult: Codable {
    let performed: String
    let appName: String
    let windowId: Int?
    let windowTitle: String?
    let focusSwitched: Bool?
    let cursor: [String: Double]?
}

enum ComputerUseHelperError: LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        }
    }
}

final class AccessibilityController {
    private static let maxAxNodes = 250

    func isAccessibilityGranted() -> Bool {
        AXIsProcessTrusted()
    }

    func listWindows() -> [WindowInfo] {
        guard let rawList = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return []
        }
        let runningApps = Dictionary(
            NSWorkspace.shared.runningApplications
                .filter { $0.processIdentifier > 0 }
                .map { ($0.processIdentifier, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        var results: [WindowInfo] = []
        for entry in rawList {
            guard
                let windowId = entry[kCGWindowNumber as String] as? Int,
                let pidNumber = entry[kCGWindowOwnerPID as String] as? NSNumber,
                let boundsDict = entry[kCGWindowBounds as String] as? [String: Any]
            else { continue }
            let layer = (entry[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
            if layer != 0 { continue }
            let pid = pid_t(pidNumber.int32Value)
            let app = runningApps[pid]
            if app?.activationPolicy == .prohibited { continue }
            let x = (boundsDict["X"] as? NSNumber)?.doubleValue ?? 0
            let y = (boundsDict["Y"] as? NSNumber)?.doubleValue ?? 0
            let width = (boundsDict["Width"] as? NSNumber)?.doubleValue ?? 0
            let height = (boundsDict["Height"] as? NSNumber)?.doubleValue ?? 0
            if width < 2 || height < 2 { continue }
            let ownerName = (entry[kCGWindowOwnerName as String] as? String) ?? app?.localizedName ?? "Unknown"
            if ownerName == "Window Server" || ownerName == "Dock" || ownerName == "Control Center" { continue }
            let title = (entry[kCGWindowName as String] as? String) ?? ""
            let onScreen = (entry[kCGWindowIsOnscreen as String] as? Bool) ?? false
            let minimized = !onScreen && (app?.isHidden == true || isAxWindowMinimized(pid: pid, title: title))
            results.append(
                WindowInfo(
                    windowId: windowId,
                    appName: ownerName,
                    bundleId: app?.bundleIdentifier,
                    pid: pid,
                    title: title,
                    bounds: WindowBounds(x: x, y: y, width: width, height: height),
                    minimized: minimized,
                    onScreen: onScreen
                )
            )
        }
        return results
    }

    func resolveWindow(windowId: Int?, appName: String?) throws -> WindowInfo {
        let windows = listWindows()
        if let windowId = windowId {
            guard let found = windows.first(where: { $0.windowId == windowId }) else {
                throw ComputerUseHelperError.message("Window \(windowId) was not found or has closed.")
            }
            if found.minimized {
                throw ComputerUseHelperError.message("Window \(windowId) (\(found.appName)) is minimized.")
            }
            return found
        }
        if let appName = appName?.trimmingCharacters(in: .whitespacesAndNewlines), !appName.isEmpty {
            let lower = appName.lowercased()
            if let exact = windows.first(where: { $0.appName.lowercased() == lower && !$0.minimized }) {
                return exact
            }
            if let partial = windows.first(where: { $0.appName.lowercased().contains(lower) && !$0.minimized }) {
                return partial
            }
            throw ComputerUseHelperError.message("No open, unminimized window found for app \"\(appName)\".")
        }
        throw ComputerUseHelperError.message("Either windowId or appName is required.")
    }

    func inspectWindow(windowId: Int?, appName: String?, maxDepth: Int) throws -> (window: WindowInfo, axTree: [AxNode]) {
        guard isAccessibilityGranted() else {
            throw ComputerUseHelperError.message("Accessibility permission is not granted. Enable it in System Settings > Privacy & Security > Device Control and Data Access (Accessibility).")
        }
        let window = try resolveWindow(windowId: windowId, appName: appName)
        let axWindow = try findAxWindow(for: window)
        var visited = 0
        let children = buildAxChildren(element: axWindow, prefix: "", depth: 0, maxDepth: max(1, min(maxDepth, 8)), visited: &visited)
        return (window, children)
    }

    func performAct(params: [String: Any]) throws -> ActDriverResult {
        guard isAccessibilityGranted() else {
            throw ComputerUseHelperError.message("Accessibility permission is not granted. Enable it in System Settings > Privacy & Security > Device Control and Data Access (Accessibility).")
        }
        guard let action = params["action"] as? String else {
            throw ComputerUseHelperError.message("Missing action parameter.")
        }
        if action == "launch_app" {
            let appName = params["appName"] as? String
            let bundleId = params["bundleId"] as? String
            return try launchApp(appName: appName, bundleId: bundleId)
        }

        let windowId = params["windowId"] as? Int
        let appName = params["appName"] as? String
        let window = try resolveWindow(windowId: windowId, appName: appName)

        switch action {
        case "ax_press":
            guard let elementPath = params["elementPath"] as? String else {
                throw ComputerUseHelperError.message("ax_press requires elementPath.")
            }
            let axWindow = try findAxWindow(for: window)
            let element = try resolveAxElement(in: axWindow, path: elementPath)
            let err = AXUIElementPerformAction(element, kAXPressAction as CFString)
            guard err == .success else {
                throw ComputerUseHelperError.message("AXPress failed on \(elementPath) in \(window.appName) (code \(err.rawValue)).")
            }
            let frame = readFrame(element)
            return ActDriverResult(
                performed: "Pressed element \(elementPath)",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: false,
                cursor: centerCursor(frame: frame, relativeTo: window.bounds)
            )

        case "ax_set_value":
            guard let elementPath = params["elementPath"] as? String, let value = params["value"] as? String else {
                throw ComputerUseHelperError.message("ax_set_value requires elementPath and value.")
            }
            let axWindow = try findAxWindow(for: window)
            let element = try resolveAxElement(in: axWindow, path: elementPath)
            let err = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef)
            guard err == .success else {
                throw ComputerUseHelperError.message("AXSetValue failed on \(elementPath) in \(window.appName) (code \(err.rawValue)).")
            }
            let frame = readFrame(element)
            return ActDriverResult(
                performed: "Set value on \(elementPath)",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: false,
                cursor: centerCursor(frame: frame, relativeTo: window.bounds)
            )

        case "ax_menu":
            guard let menuPath = params["menuPath"] as? [String], !menuPath.isEmpty else {
                throw ComputerUseHelperError.message("ax_menu requires a non-empty menuPath.")
            }
            try performMenuAction(pid: window.pid, menuPath: menuPath)
            return ActDriverResult(
                performed: "Triggered menu \(menuPath.joined(separator: " > "))",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: false,
                cursor: nil
            )

        case "click", "double_click", "right_click":
            guard let x = (params["x"] as? NSNumber)?.doubleValue, let y = (params["y"] as? NSNumber)?.doubleValue else {
                throw ComputerUseHelperError.message("\(action) requires x and y coordinates.")
            }
            try activateWindow(window)
            let screenPoint = CGPoint(x: window.bounds.x + x, y: window.bounds.y + y)
            let clickCount = action == "double_click" ? 2 : 1
            let button: CGMouseButton = action == "right_click" ? .right : .left
            try postMouseClick(at: screenPoint, button: button, clickCount: clickCount)
            return ActDriverResult(
                performed: "\(action) at (\(Int(x)), \(Int(y)))",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: true,
                cursor: ["x": x, "y": y]
            )

        case "drag":
            guard
                let x = (params["x"] as? NSNumber)?.doubleValue,
                let y = (params["y"] as? NSNumber)?.doubleValue,
                let toX = (params["toX"] as? NSNumber)?.doubleValue,
                let toY = (params["toY"] as? NSNumber)?.doubleValue
            else {
                throw ComputerUseHelperError.message("drag requires x, y, toX, and toY.")
            }
            try activateWindow(window)
            let start = CGPoint(x: window.bounds.x + x, y: window.bounds.y + y)
            let end = CGPoint(x: window.bounds.x + toX, y: window.bounds.y + toY)
            try postDrag(from: start, to: end)
            return ActDriverResult(
                performed: "Dragged from (\(Int(x)), \(Int(y))) to (\(Int(toX)), \(Int(toY)))",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: true,
                cursor: ["x": toX, "y": toY]
            )

        case "type":
            guard let text = params["text"] as? String else {
                throw ComputerUseHelperError.message("type requires text.")
            }
            try activateWindow(window)
            try postUnicodeText(text)
            return ActDriverResult(
                performed: "Typed \(text.count) character(s)",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: true,
                cursor: nil
            )

        case "key":
            guard let key = params["key"] as? String else {
                throw ComputerUseHelperError.message("key requires key name.")
            }
            let modifiers = params["modifiers"] as? [String] ?? []
            try activateWindow(window)
            try postKey(named: key, modifiers: modifiers)
            return ActDriverResult(
                performed: "Pressed key \(modifiers.isEmpty ? key : "\(modifiers.joined(separator: "+"))+\(key)")",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: true,
                cursor: nil
            )

        case "scroll":
            let deltaX = (params["deltaX"] as? NSNumber)?.int32Value ?? 0
            let deltaY = (params["deltaY"] as? NSNumber)?.int32Value ?? -3
            try activateWindow(window)
            if let x = (params["x"] as? NSNumber)?.doubleValue, let y = (params["y"] as? NSNumber)?.doubleValue {
                let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: window.bounds.x + x, y: window.bounds.y + y), mouseButton: .left)
                move?.post(tap: .cghidEventTap)
            }
            guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: deltaY, wheel2: deltaX, wheel3: 0) else {
                throw ComputerUseHelperError.message("Failed to construct scroll event.")
            }
            event.post(tap: .cghidEventTap)
            return ActDriverResult(
                performed: "Scrolled (dx=\(deltaX), dy=\(deltaY))",
                appName: window.appName,
                windowId: window.windowId,
                windowTitle: window.title,
                focusSwitched: true,
                cursor: nil
            )

        default:
            throw ComputerUseHelperError.message("Unsupported action \"\(action)\".")
        }
    }

    func focusWindow(windowId: Int) throws {
        let window = try resolveWindow(windowId: windowId, appName: nil)
        try activateWindow(window)
    }

    private func activateWindow(_ window: WindowInfo) throws {
        if let app = NSRunningApplication(processIdentifier: window.pid) {
            app.activate(options: [.activateAllWindows])
        }
        if let axWindow = try? findAxWindow(for: window) {
            AXUIElementPerformAction(axWindow, kAXRaiseAction as CFString)
        }
        Thread.sleep(forTimeInterval: 0.08)
    }

    private func launchApp(appName: String?, bundleId: String?) throws -> ActDriverResult {
        let workspace = NSWorkspace.shared
        var appURL: URL?
        if let bundleId = bundleId, !bundleId.isEmpty {
            appURL = workspace.urlForApplication(withBundleIdentifier: bundleId)
        }
        if appURL == nil, let appName = appName, !appName.isEmpty {
            let candidates = [
                "/Applications/\(appName).app",
                "/System/Applications/\(appName).app",
                "/System/Applications/Utilities/\(appName).app",
            ]
            for path in candidates where FileManager.default.fileExists(atPath: path) {
                appURL = URL(fileURLWithPath: path)
                break
            }
            if appURL == nil {
                appURL = workspace.urlForApplication(withBundleIdentifier: appName)
            }
        }
        guard let url = appURL else {
            let label = bundleId ?? appName ?? "(unspecified)"
            throw ComputerUseHelperError.message("Application \"\(label)\" could not be located.")
        }
        let semaphore = DispatchSemaphore(value: 0)
        var launchedApp: NSRunningApplication?
        var launchError: Error?
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        workspace.openApplication(at: url, configuration: config) { app, error in
            launchedApp = app
            launchError = error
            semaphore.signal()
        }
        semaphore.wait()
        if let error = launchError {
            throw ComputerUseHelperError.message("Failed to launch application: \(error.localizedDescription)")
        }
        Thread.sleep(forTimeInterval: 0.25)
        let resolvedName = launchedApp?.localizedName ?? appName ?? url.deletingPathExtension().lastPathComponent
        let matchingWindow = listWindows().first(where: {
            if let pid = launchedApp?.processIdentifier, $0.pid == pid { return true }
            return $0.appName.lowercased() == resolvedName.lowercased()
        })
        return ActDriverResult(
            performed: "Launched \(resolvedName)",
            appName: resolvedName,
            windowId: matchingWindow?.windowId,
            windowTitle: matchingWindow?.title,
            focusSwitched: false,
            cursor: nil
        )
    }

    private func isAxWindowMinimized(pid: pid_t, title: String) -> Bool {
        let appElement = AXUIElementCreateApplication(pid)
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &value) == .success,
              let windows = value as? [AXUIElement]
        else { return false }
        for win in windows {
            let winTitle = readStringAttribute(win, kAXTitleAttribute) ?? ""
            if title.isEmpty || winTitle == title {
                var minVal: AnyObject?
                if AXUIElementCopyAttributeValue(win, kAXMinimizedAttribute as CFString, &minVal) == .success,
                   let flag = minVal as? Bool {
                    return flag
                }
            }
        }
        return false
    }

    private func findAxWindow(for window: WindowInfo) throws -> AXUIElement {
        let appElement = AXUIElementCreateApplication(window.pid)
        var value: AnyObject?
        let result = AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &value)
        guard result == .success, let axWindows = value as? [AXUIElement], !axWindows.isEmpty else {
            throw ComputerUseHelperError.message("Application \(window.appName) exposed no accessibility windows.")
        }
        if !window.title.isEmpty,
           let byTitle = axWindows.first(where: { readStringAttribute($0, kAXTitleAttribute) == window.title }) {
            return byTitle
        }
        if let byFrame = axWindows.first(where: {
            guard let frame = readFrame($0) else { return false }
            return abs(frame.x - window.bounds.x) < 4 && abs(frame.y - window.bounds.y) < 4
        }) {
            return byFrame
        }
        return axWindows[0]
    }

    private func buildAxChildren(
        element: AXUIElement,
        prefix: String,
        depth: Int,
        maxDepth: Int,
        visited: inout Int
    ) -> [AxNode] {
        guard depth < maxDepth, visited < Self.maxAxNodes else { return [] }
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success,
              let children = value as? [AXUIElement]
        else { return [] }
        var nodes: [AxNode] = []
        for (index, child) in children.enumerated() {
            if visited >= Self.maxAxNodes { break }
            visited += 1
            let path = prefix.isEmpty ? "\(index)" : "\(prefix)/\(index)"
            let role = readStringAttribute(child, kAXRoleAttribute) ?? "AXUnknown"
            let title = readStringAttribute(child, kAXTitleAttribute)
            let label = readStringAttribute(child, kAXDescriptionAttribute)
            let val = readValueString(child)
            let enabled = readBoolAttribute(child, kAXEnabledAttribute) ?? true
            let focused = readBoolAttribute(child, kAXFocusedAttribute)
            let frame = readFrame(child)
            var actionNamesRef: CFArray?
            AXUIElementCopyActionNames(child, &actionNamesRef)
            let actions = (actionNamesRef as? [String]) ?? []
            let nested = buildAxChildren(element: child, prefix: path, depth: depth + 1, maxDepth: maxDepth, visited: &visited)
            nodes.append(
                AxNode(
                    path: path,
                    role: role,
                    title: title,
                    label: label,
                    value: val,
                    enabled: enabled,
                    focused: focused,
                    frame: frame,
                    actions: actions,
                    children: nested.isEmpty ? nil : nested
                )
            )
        }
        return nodes
    }

    private func resolveAxElement(in root: AXUIElement, path: String) throws -> AXUIElement {
        let segments = path.split(separator: "/").compactMap { Int($0) }
        guard !segments.isEmpty else {
            throw ComputerUseHelperError.message("Invalid accessibility element path: \(path)")
        }
        var current = root
        for segment in segments {
            var value: AnyObject?
            guard AXUIElementCopyAttributeValue(current, kAXChildrenAttribute as CFString, &value) == .success,
                  let children = value as? [AXUIElement],
                  segment >= 0,
                  segment < children.count
            else {
                throw ComputerUseHelperError.message("Accessibility element \(path) no longer exists in the window.")
            }
            current = children[segment]
        }
        return current
    }

    private func performMenuAction(pid: pid_t, menuPath: [String]) throws {
        let appElement = AXUIElementCreateApplication(pid)
        var menuBarRef: AnyObject?
        guard AXUIElementCopyAttributeValue(appElement, kAXMenuBarAttribute as CFString, &menuBarRef) == .success,
              let menuBar = menuBarRef,
              CFGetTypeID(menuBar) == AXUIElementGetTypeID()
        else {
            throw ComputerUseHelperError.message("Application menu bar is unavailable.")
        }
        var container = menuBar as! AXUIElement
        for (index, itemName) in menuPath.enumerated() {
            var childrenRef: AnyObject?
            guard AXUIElementCopyAttributeValue(container, kAXChildrenAttribute as CFString, &childrenRef) == .success,
                  let items = childrenRef as? [AXUIElement]
            else {
                throw ComputerUseHelperError.message("Menu container at step \(index + 1) (\(itemName)) has no items.")
            }
            guard let matched = items.first(where: {
                let title = readStringAttribute($0, kAXTitleAttribute) ?? ""
                return title.caseInsensitiveCompare(itemName) == .orderedSame
            }) else {
                throw ComputerUseHelperError.message("Menu item \"\(itemName)\" was not found.")
            }
            if index == menuPath.count - 1 {
                let err = AXUIElementPerformAction(matched, kAXPressAction as CFString)
                guard err == .success else {
                    throw ComputerUseHelperError.message("Failed to trigger menu item \"\(itemName)\" (code \(err.rawValue)).")
                }
                return
            }
            var submenuRef: AnyObject?
            if AXUIElementCopyAttributeValue(matched, kAXChildrenAttribute as CFString, &submenuRef) == .success,
               let submenus = submenuRef as? [AXUIElement],
               let firstMenu = submenus.first {
                container = firstMenu
            } else {
                container = matched
            }
        }
    }

    private func readStringAttribute(_ element: AXUIElement, _ attr: String) -> String? {
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(element, attr as CFString, &value) == .success else { return nil }
        return value as? String
    }

    private func readBoolAttribute(_ element: AXUIElement, _ attr: String) -> Bool? {
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(element, attr as CFString, &value) == .success else { return nil }
        return value as? Bool
    }

    private func readValueString(_ element: AXUIElement) -> String? {
        var value: AnyObject?
        guard AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &value) == .success, let raw = value else {
            return nil
        }
        if let str = raw as? String { return String(str.prefix(200)) }
        if let num = raw as? NSNumber { return num.stringValue }
        return nil
    }

    private func readFrame(_ element: AXUIElement) -> WindowBounds? {
        var posRef: AnyObject?
        var sizeRef: AnyObject?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let posVal = posRef,
              let sizeVal = sizeRef,
              CFGetTypeID(posVal) == AXValueGetTypeID(),
              CFGetTypeID(sizeVal) == AXValueGetTypeID()
        else { return nil }
        var point = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(posVal as! AXValue, .cgPoint, &point),
              AXValueGetValue(sizeVal as! AXValue, .cgSize, &size)
        else { return nil }
        return WindowBounds(x: Double(point.x), y: Double(point.y), width: Double(size.width), height: Double(size.height))
    }

    private func centerCursor(frame: WindowBounds?, relativeTo windowBounds: WindowBounds) -> [String: Double]? {
        guard let frame = frame else { return nil }
        return [
            "x": (frame.x + frame.width / 2.0) - windowBounds.x,
            "y": (frame.y + frame.height / 2.0) - windowBounds.y,
        ]
    }

    private func postMouseClick(at point: CGPoint, button: CGMouseButton, clickCount: Int) throws {
        let downType: CGEventType = button == .right ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = button == .right ? .rightMouseUp : .leftMouseUp
        guard let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: button) else {
            throw ComputerUseHelperError.message("Failed to construct mouse move event.")
        }
        move.post(tap: .cghidEventTap)
        for index in 1...clickCount {
            guard
                let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: point, mouseButton: button),
                let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: button)
            else {
                throw ComputerUseHelperError.message("Failed to construct mouse click event.")
            }
            down.setIntegerValueField(.mouseEventClickState, value: Int64(index))
            up.setIntegerValueField(.mouseEventClickState, value: Int64(index))
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)
        }
    }

    private func postDrag(from start: CGPoint, to end: CGPoint) throws {
        guard
            let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left),
            let drag = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: end, mouseButton: .left),
            let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left)
        else {
            throw ComputerUseHelperError.message("Failed to construct drag events.")
        }
        down.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
        drag.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.03)
        up.post(tap: .cghidEventTap)
    }

    private func postUnicodeText(_ text: String) throws {
        for scalar in text.utf16 {
            var codeUnit = scalar
            guard
                let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
                let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
            else {
                throw ComputerUseHelperError.message("Failed to construct keyboard text event.")
            }
            down.keyboardSetUnicodeString(stringLength: 1, unicodeString: &codeUnit)
            up.keyboardSetUnicodeString(stringLength: 1, unicodeString: &codeUnit)
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)
        }
    }

    private func postKey(named key: String, modifiers: [String]) throws {
        guard let keyCode = Self.keyCodes[key.lowercased()] else {
            throw ComputerUseHelperError.message("Unknown key name \"\(key)\".")
        }
        var flags: CGEventFlags = []
        for mod in modifiers {
            switch mod.lowercased() {
            case "command", "cmd": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "option", "alt": flags.insert(.maskAlternate)
            case "control", "ctrl": flags.insert(.maskControl)
            default: break
            }
        }
        guard
            let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true),
            let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false)
        else {
            throw ComputerUseHelperError.message("Failed to construct key event.")
        }
        down.flags = flags
        up.flags = flags
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }

    private static let keyCodes: [String: CGKeyCode] = [
        "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51,
        "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
        "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31,
        "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    ]
}
