import SwiftUI
import WebKit

struct ContentView: View {
    /// The same site the Android app opens. Change this (and the stored address) when the domain changes.
    static let defaultServer = "https://y-sprintcom.onrender.com/"

    @AppStorage("serverURL") private var serverURL = ContentView.defaultServer
    @StateObject private var model = WebViewModel(homeURL: URL(string: ContentView.defaultServer)!)
    @State private var draft = ContentView.defaultServer
    @State private var showOffline = false

    var body: some View {
        ZStack(alignment: .top) {
            WebViewContainer(model: model)
                .ignoresSafeArea()

            if model.isLoading && !showOffline {
                ProgressView()
                    .padding(10)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.top, 8)
            }

            if showOffline {
                offlineOverlay
            }
        }
        .onAppear {
            draft = serverURL
            if let u = URL(string: serverURL), u.absoluteString != model.homeURL.absoluteString {
                model.load(u)
            }
        }
        .onChange(of: model.loadError) { err in
            if err != nil { showOffline = true }
        }
    }

    private var offlineOverlay: some View {
        ZStack {
            Color.black.opacity(0.6).ignoresSafeArea()
            ScrollView {
                VStack(spacing: 14) {
                    Image(systemName: "wifi.exclamationmark")
                        .font(.system(size: 40, weight: .semibold))
                        .foregroundStyle(.white)
                    Text("OFFLINE MODE").font(.headline).foregroundStyle(.white)
                    Text("Walang connection sa server. I-check ang internet, o kumonek sa LAN/hotspot server ng ride.")
                        .font(.subheadline)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white.opacity(0.8))

                    TextField(ContentView.defaultServer, text: $draft)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .padding(12)
                        .foregroundStyle(.white)
                        .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(.white.opacity(0.25)))

                    Button(action: applyDraft) {
                        Text("Try again").fontWeight(.bold).frame(maxWidth: .infinity).padding(12)
                    }
                    .background(Color(red: 0.894, green: 0.063, blue: 0.176), in: RoundedRectangle(cornerRadius: 12))
                    .foregroundStyle(.white)

                    Button {
                        serverURL = ContentView.defaultServer
                        draft = serverURL
                        showOffline = false
                        model.load(URL(string: serverURL)!)
                    } label: {
                        Text("Online site").frame(maxWidth: .infinity).padding(12)
                    }
                    .background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    .foregroundStyle(.white)

                    if let err = model.loadError {
                        Text(err)
                            .font(.caption2)
                            .foregroundStyle(.white.opacity(0.55))
                            .lineLimit(4)
                    }
                    Text("Sa LAN server, gamitin ang https address nito. Kailangan ng HTTPS para sa mikropono.")
                        .font(.caption2)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white.opacity(0.5))
                }
                .padding(22)
                .frame(maxWidth: 420)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 22))
                .padding(20)
            }
        }
    }

    private func applyDraft() {
        var s = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { s = ContentView.defaultServer }
        if !s.lowercased().hasPrefix("http://") && !s.lowercased().hasPrefix("https://") { s = "https://" + s }
        guard let u = URL(string: s), u.host != nil else { return }
        serverURL = s
        showOffline = false
        model.load(u)
    }
}

struct WebViewContainer: UIViewRepresentable {
    let model: WebViewModel

    func makeUIView(context: Context) -> WKWebView { model.webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
