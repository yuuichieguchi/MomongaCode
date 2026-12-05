import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

struct CapturedScreenshot: Codable {
    let mediaType: String
    let data: String
}

final class WindowStreamDelegate: NSObject, SCStreamOutput, SCStreamDelegate {
    private let windowId: Int
    private let onFrame: (Int, NSImage) -> Void

    init(windowId: Int, onFrame: @escaping (Int, NSImage) -> Void) {
        self.windowId = windowId
        self.onFrame = onFrame
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        let rep = NSCIImageRep(ciImage: ciImage)
        let image = NSImage(size: rep.size)
        image.addRepresentation(rep)
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.onFrame(self.windowId, image)
        }
    }
}

final class ScreenCaptureManager {
    private var streams: [Int: (stream: SCStream, delegate: WindowStreamDelegate)] = [:]
    private let queue = DispatchQueue(label: "com.momonga.computer-use.capture")

    func isScreenCaptureGranted() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    func captureWindowScreenshot(windowId: Int, maxEdge: Int = 1280) throws -> CapturedScreenshot {
        guard isScreenCaptureGranted() else {
            throw ComputerUseHelperError.message("Screen Recording permission is not granted. Enable it in System Settings > Privacy & Security > Screen Recording.")
        }
        let scWindow = try resolveShareableWindow(windowId: windowId)
        let filter = SCContentFilter(desktopIndependentWindow: scWindow)
        let config = SCStreamConfiguration()
        let srcWidth = max(1.0, Double(scWindow.frame.width))
        let srcHeight = max(1.0, Double(scWindow.frame.height))
        let scale = min(1.0, Double(maxEdge) / max(srcWidth, srcHeight))
        config.width = max(1, Int((srcWidth * scale).rounded()))
        config.height = max(1, Int((srcHeight * scale).rounded()))
        config.scalesToFit = true
        config.showsCursor = false

        let semaphore = DispatchSemaphore(value: 0)
        var capturedImage: CGImage?
        var captureError: Error?
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
            capturedImage = image
            captureError = error
            semaphore.signal()
        }
        semaphore.wait()
        if let error = captureError {
            throw ComputerUseHelperError.message("Failed to capture window \(windowId): \(error.localizedDescription)")
        }
        guard let cgImage = capturedImage else {
            throw ComputerUseHelperError.message("Window \(windowId) produced an empty screenshot.")
        }
        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        if let png = bitmap.representation(using: .png, properties: [:]), png.count <= 4 * 1024 * 1024 {
            return CapturedScreenshot(mediaType: "image/png", data: png.base64EncodedString())
        }
        guard let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.78]) else {
            throw ComputerUseHelperError.message("Failed to encode window \(windowId) screenshot.")
        }
        return CapturedScreenshot(mediaType: "image/jpeg", data: jpeg.base64EncodedString())
    }

    func ensureStream(windowId: Int, onFrame: @escaping (Int, NSImage) -> Void) {
        guard isScreenCaptureGranted(), streams[windowId] == nil else { return }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self, let scWindow = try? self.resolveShareableWindow(windowId: windowId) else { return }
            let filter = SCContentFilter(desktopIndependentWindow: scWindow)
            let config = SCStreamConfiguration()
            let srcWidth = max(1.0, Double(scWindow.frame.width))
            let srcHeight = max(1.0, Double(scWindow.frame.height))
            let scale = min(1.0, 960.0 / max(srcWidth, srcHeight))
            config.width = max(1, Int((srcWidth * scale).rounded()))
            config.height = max(1, Int((srcHeight * scale).rounded()))
            config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
            config.showsCursor = false
            let delegate = WindowStreamDelegate(windowId: windowId, onFrame: onFrame)
            let stream = SCStream(filter: filter, configuration: config, delegate: delegate)
            do {
                try stream.addStreamOutput(delegate, type: .screen, sampleHandlerQueue: self.queue)
                stream.startCapture { error in
                    if error == nil {
                        DispatchQueue.main.async {
                            self.streams[windowId] = (stream, delegate)
                        }
                    }
                }
            } catch {
                // Ignore transient stream setup errors in viewer.
            }
        }
    }

    func stopAllStreams() {
        let active = streams.values
        streams.removeAll()
        for entry in active {
            entry.stream.stopCapture { _ in }
        }
    }

    private func resolveShareableWindow(windowId: Int) throws -> SCWindow {
        let semaphore = DispatchSemaphore(value: 0)
        var shareable: SCShareableContent?
        var lookupError: Error?
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, error in
            shareable = content
            lookupError = error
            semaphore.signal()
        }
        semaphore.wait()
        if let error = lookupError {
            throw ComputerUseHelperError.message("ScreenCaptureKit failed: \(error.localizedDescription)")
        }
        guard let window = shareable?.windows.first(where: { Int($0.windowID) == windowId }) else {
            throw ComputerUseHelperError.message("Window \(windowId) is not available for capture.")
        }
        return window
    }
}
