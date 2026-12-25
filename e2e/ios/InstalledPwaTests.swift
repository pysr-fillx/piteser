import XCTest

/// Run on the briefing or a populated private Piteser chat in the paired test PWA.
@MainActor
final class InstalledPwaTests: XCTestCase {
    let pwa = XCUIApplication(bundleIdentifier: "com.apple.webapp")
    let device = XCUIDevice.shared
    private var isBriefing = false
    private var draft: String?

    func testInstalledChat() async throws {
        guard pwa.state == .runningForeground else {
            XCTFail("Open the Piteser fixture from its Home Screen icon first.")
            return
        }
        let send = pwa.webViews.buttons["Send message"].firstMatch
        let field = pwa.webViews.textViews["Message Piteser"].firstMatch
        guard send.waitForExistence(timeout: 20), field.exists else {
            XCTFail("Open the test briefing or a populated Piteser chat and dismiss the keyboard.")
            return
        }
        isBriefing = pwa.webViews.buttons["Switch work"].firstMatch.exists
        draft = field.value as? String
        if let hinge = device.hinge {
            device.orientation = .portrait
            if hinge.angle > 0.05 {
                try await verify("Before fold", width: 951, height: 669, send: send)
            }
            hinge.angle = 0
            try await verify("Cover", width: 466, height: 678, send: send)
            hinge.angle = .pi
            try await verify("Open landscape", width: 951, height: 669, send: send)
            // Duo's default open display is landscape. Turning the device
            // sideways gives a portrait interface in either direction.
            device.orientation = .landscapeLeft
            try await verify("Open portrait", width: 669, height: 951, send: send)
            device.orientation = .landscapeRight
            try await verify("Reverse portrait", width: 669, height: 951, send: send)
            device.orientation = .portrait
            try await verify("After rotation", width: 951, height: 669, send: send)
            hinge.angle = 0
            try await verify("Cover after rotation", width: 466, height: 678, send: send)
            hinge.angle = .pi
            try await verify("Reopened", width: 951, height: 669, send: send)
        } else {
            device.orientation = .portrait
            try await verify("iPhone 18 Pro", width: 402, height: 874, send: send)
        }
    }

    func verify(_ label: String, width: CGFloat, height: CGFloat, send: XCUIElement) async throws {
        // The physical screen can switch before WebKit reflows. Require
        // matching dimensions and a stable Send frame across two readings.
        let deadline = ContinuousClock.now + .seconds(60)
        var previous: CGRect?
        var settled: CGRect?
        while ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(800))
            let size = XCUIScreen.main.screenshot().image.size
            guard abs(size.width - width) < 1, abs(size.height - height) < 1 else {
                previous = nil
                continue
            }
            let page = pwa.webViews.firstMatch.frame
            guard abs(page.width - width) < 1, abs(page.height - height) < 1, send.exists else {
                previous = nil
                continue
            }
            let current = send.frame
            if current == previous, !current.isEmpty, current.minY >= 0,
               current.maxX <= width, current.maxY <= height {
                settled = current
                break
            }
            previous = current
        }
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = label
        capture.lifetime = .keepAlways
        add(capture)
        guard let frame = settled else {
            XCTFail("Web content did not settle on \(label). Last Send frame: \(String(describing: previous))")
            return
        }
        XCTAssertTrue(pwa.state == .runningForeground)
        XCTAssertEqual(pwa.webViews.buttons["Switch work"].firstMatch.exists, isBriefing,
                       "The active view changed on \(label).")
        let field = pwa.webViews.textViews["Message Piteser"].firstMatch
        XCTAssertTrue(field.isHittable, "The private composer is clipped on \(label).")
        XCTAssertEqual(field.value as? String, draft, "The private draft changed on \(label).")
        XCTAssertGreaterThanOrEqual(field.frame.minX, 0, label)
        XCTAssertLessThanOrEqual(field.frame.maxX, width, label)
        XCTAssertTrue(send.isHittable, "Send is clipped on \(label).")
        // The home indicator and composer padding fit within 84 points.
        // A second status-bar inset leaves a gap of over 120 on Duo.
        XCTAssertLessThan(height - frame.maxY, 84, label)
    }
}
