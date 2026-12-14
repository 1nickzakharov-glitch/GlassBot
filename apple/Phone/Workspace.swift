import SwiftUI
import WebKit

struct PhoneWeb: UIViewRepresentable {
  @ObservedObject var link: LinkStore
  let section: String
  func makeCoordinator() -> PhoneBridge { PhoneBridge(link: link) }
  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.userContentController.addScriptMessageHandler(
      context.coordinator, contentWorld: .page, name: "glassbot")
    let route = String(decoding: try! JSONEncoder().encode(section), as: UTF8.self)
    config.userContentController.addUserScript(
      WKUserScript(
        source: "window.glassbotSection = " + route, injectionTime: .atDocumentStart,
        forMainFrameOnly: true))
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = context.coordinator
    web.uiDelegate = context.coordinator
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.scrollView.bounces = false
    web.isOpaque = false
    web.backgroundColor = .clear
    if let file = Bundle.main.url(forResource: "GlassBot", withExtension: "html") {
      web.loadFileURL(file, allowingReadAccessTo: file)
    }
    return web
  }
  func updateUIView(_ web: WKWebView, context: Context) {}
  static func dismantleUIView(_ uiView: WKWebView, coordinator: PhoneBridge) {
    uiView.configuration.userContentController.removeScriptMessageHandler(
      forName: "glassbot", contentWorld: .page)
  }
}
@MainActor
final class PhoneBridge: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate,
  WKUIDelegate
{
  let link: LinkStore
  init(link: LinkStore) { self.link = link }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if let url = action.request.url {
      if url.isFileURL
        && url.standardizedFileURL
          == Bundle.main.url(forResource: "GlassBot", withExtension: "html")?.standardizedFileURL
      {
        decisionHandler(.allow)
        return
      }
      if action.navigationType == .linkActivated
        && ["https", "http", "mailto"].contains(url.scheme ?? "")
      {
        UIApplication.shared.open(url)
      }
    }
    decisionHandler(.cancel)
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame, message.webView?.url?.isFileURL == true,
      let input = message.body as? [String: Any], let path = input["path"] as? String,
      let method = input["method"] as? String
    else {
      replyHandler(nil, "Invalid request")
      return
    }
    guard let pair = link.pairing, link.fullAccess else {
      replyHandler(nil, "Подключите Mac")
      return
    }
    Task {
      do {
        let bytes = try JSONSerialization.data(withJSONObject: [
          "kind": "interface", "path": path, "method": method, "payload": input["body"] ?? NSNull(),
        ])
        let response = try await pair.interface(bytes)
        guard pair.token == link.pairing?.token else {
          replyHandler(nil, "Ключ изменился")
          return
        }
        replyHandler(["status": response.status, "json": response.json], nil)
      } catch { replyHandler(nil, "Проверьте связь с Mac.") }
    }
  }
}
