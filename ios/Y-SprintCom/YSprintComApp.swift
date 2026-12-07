import SwiftUI
import AVFoundation

@main
struct YSprintComApp: App {
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
        .onChange(of: scenePhase) { phase in
            // Keep the voice intercom alive (speaker + mic) while the app is in use or in the background.
            if phase == .active || phase == .background { AudioSession.configure() }
        }
    }
}

/// Voice-chat friendly audio session: loud speaker, headset/bluetooth support, low latency.
enum AudioSession {
    static func configure() {
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
            try s.setActive(true)
        } catch {
            print("audio session:", error.localizedDescription)
        }
    }
}
