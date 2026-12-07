import SwiftUI
import WebKit
import UIKit

/// Owns the WKWebView and mirrors what the Android app does around the website:
/// mic / location / camera allowed, JS dialogs, native share bridge, external links in Safari,
/// downloads, background audio, and a LAN server option with a private-network-only trust rule.
final class WebViewModel: NSObject, ObservableObject {
    @Published var isLoading = false
    @Published var loadError: String?
    @Published var canGoBack = false
    @Published var canGoForward = false

    let webView: WKWebView
    private(set) var homeURL: URL
    private var downloads: [ObjectIdentifier: URL] = [:]

    init(homeURL: URL) {
        self.homeURL = homeURL

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.websiteDataStore = .default()

        let controller = WKUserContentController()
        controller.addUserScript(WKUserScript(source: Self.shareShim, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        config.userContentController = controller

        webView = WKWebView(frame: .zero, configuration: config)
        super.init()

        controller.add(self, name: "sprintShare")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = UIColor(red: 4 / 255, green: 26 / 255, blue: 110 / 255, alpha: 1)

        load(homeURL)
    }

    func load(_ url: URL) {
        homeURL = url
        loadError = nil
        webView.load(URLRequest(url: url))
    }

    func reload() {
        loadError = nil
        if webView.url != nil { webView.reload() } else { load(homeURL) }
    }

    func goBack() { webView.goBack() }
    func goForward() { webView.goForward() }

    /// Same behavior as the Android bridge: the page's navigator.share is backed by the native share sheet.
    private static let shareShim = """
    (function(){
      if (navigator.share) return;
      navigator.share = function(d){
        try {
          window.webkit.messageHandlers.sprintShare.postMessage({
            title: (d && d.title) || '', text: (d && d.text) || '', url: (d && d.url) || ''
          });
        } catch (e) {}
        return Promise.resolve();
      };
    })();
    """

    // MARK: - Hosts

    private func isTrustedHost(_ host: String?) -> Bool {
        guard let h = host?.lowercased() else { return false }
        if h == homeURL.host?.lowercased() { return true }
        return Self.isPrivateHost(h)
    }

    /// LAN / hotspot addresses (same networks the Android app allows in cleartext).
    static func isPrivateHost(_ host: String) -> Bool {
        if host == "localhost" || host.hasPrefix("127.") { return true }
        let parts = host.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4 else { return false }
        if parts[0] == 10 { return true }
        if parts[0] == 192 && parts[1] == 168 { return true }
        if parts[0] == 172 && (16...31).contains(parts[1]) { return true }
        return false
    }

    // MARK: - Presentation helpers

    private func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        var vc = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
        while let p = vc?.presentedViewController { vc = p }
        return vc
    }

    private func present(_ vc: UIViewController) {
        DispatchQueue.main.async { [weak self] in
            self?.topViewController()?.present(vc, animated: true)
        }
    }

    private func openExternal(_ url: URL) {
        DispatchQueue.main.async {
            if UIApplication.shared.canOpenURL(url) { UIApplication.shared.open(url) }
        }
    }
}

// MARK: - WKUIDelegate

extension WebViewModel: WKUIDelegate {
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: message, message: nil, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: message, message: nil, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: prompt, message: nil, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        present(a)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(isTrustedHost(origin.host) ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { openExternal(url) }
        return nil
    }
}

// MARK: - WKNavigationDelegate

extension WebViewModel: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.allow) }
        let scheme = (url.scheme ?? "").lowercased()

        if !["http", "https", "about", "blob", "data"].contains(scheme) {
            openExternal(url)
            return decisionHandler(.cancel)
        }

        if navigationAction.targetFrame == nil {                    // window.open / target=_blank
            if url.host?.lowercased() == homeURL.host?.lowercased() {
                webView.load(navigationAction.request)
            } else {
                openExternal(url)
            }
            return decisionHandler(.cancel)
        }

        if (scheme == "http" || scheme == "https") && !isTrustedHost(url.host) {
            openExternal(url)                                       // external links go to Safari
            return decisionHandler(.cancel)
        }

        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        isLoading = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoading = false
        loadError = nil
        refreshState()
        AudioSession.configure()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    private func failed(_ error: Error) {
        isLoading = false
        let e = error as NSError
        if e.code == NSURLErrorCancelled { return }
        loadError = e.localizedDescription
        refreshState()
    }

    private func refreshState() {
        canGoBack = webView.canGoBack
        canGoForward = webView.canGoForward
    }

    /// A self-signed HTTPS certificate is accepted ONLY on LAN / private hosts (offline hotspot server).
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              Self.isPrivateHost(challenge.protectionSpace.host) else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }
}

// MARK: - WKDownloadDelegate

extension WebViewModel: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ysprint-" + UUID().uuidString, isDirectory: true)
        do { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
        catch { return completionHandler(nil) }
        let dest = dir.appendingPathComponent(suggestedFilename.isEmpty ? "download" : suggestedFilename)
        downloads[ObjectIdentifier(download)] = dest
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        present(UIActivityViewController(activityItems: [url], applicationActivities: nil))
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
    }
}

// MARK: - Native share bridge

extension WebViewModel: WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "sprintShare", let body = message.body as? [String: Any] else { return }
        let text = [body["title"], body["text"], body["url"]]
            .compactMap { $0 as? String }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        guard !text.isEmpty else { return }
        present(UIActivityViewController(activityItems: [text], applicationActivities: nil))
    }
}
