import CryptoKit
import SwiftUI
import WebKit

@main struct Mac: App {
  @StateObject var client = LocalWindow()
  @AppStorage("compactSidebar") private var compact = false
  @State private var copyStatus = ""
  var body: some Scene {
    Window("GlassBot", id: "glassbot") {
      ZStack {
        HStack(spacing: 0) {
          if client.ready {
            MacSidebar(client: client, compact: compact)
            Divider()
          }
          Browser(client: client).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        if !client.ready && !client.failed && client.endpoint == nil { ProgressView("Открываем GlassBot…").allowsHitTesting(false) }
        if client.failed {
          ContentUnavailableView {
            Label("Нет связи с GlassBot", systemImage: "macwindow")
          } description: {
            Text("Проверьте, что установлен Node.js 22.18 или новее, и повторите запуск.")
          } actions: {
            Button("Повторить") { client.start() }
          }
          .background(.background)
        }
      }.frame(minWidth: 810, minHeight: 540).onAppear { client.start() }
        .sheet(isPresented: $client.recordings) {
          RecordingsView(folder: client.profile.appending(path: "watch"))
        }
        .preferredColorScheme(client.dark ? .dark : .light)
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
          client.runtime.stop()
        }
        .toolbar {
          ToolbarItem(placement: .navigation) {
            Button("Боковое меню", systemImage: "sidebar.left") {
              withAnimation(.easeInOut(duration: 0.18)) { compact.toggle() }
            }.help(compact ? "Показать подписи" : "Свернуть подписи")
          }
          ToolbarItemGroup(placement: .primaryAction) {
            Button("Поиск", systemImage: "magnifyingglass") { client.command("search") }
              .help("Поиск в чатах (⌘F)")
            Button("Новый чат", systemImage: "square.and.pencil") { client.command("new") }
              .help("Новый чат (⌘N)")
          }
          ToolbarItemGroup(placement: .automatic) {
            if client.local {
              Button("Связать iPhone", systemImage: "iphone") {
                copyStatus = ""
                client.pairing.toggle()
              }
              .help("Подключить iPhone и Apple Watch")
              .labelStyle(.titleAndIcon)
              .popover(isPresented: $client.pairing) {
                VStack(alignment: .leading, spacing: 12) {
                  Label("iPhone и Apple Watch", systemImage: "applewatch").font(.headline)
                  if client.runtime.host == nil {
                    Text("Подключите Mac к домашней сети Wi-Fi и перезапустите GlassBot.").foregroundStyle(.orange)
                  }
                  Text("Подключите iPhone к той же сети Wi-Fi. В GlassBot откройте «Ещё» → «Mac и Apple Watch» и вставьте ключ.")
                  Text("Ключ даёт доступ к чатам. После подключения записи из очереди попадут на этот Mac. Не пересылайте ключ.")
                    .foregroundStyle(.secondary).font(.callout)
                  Button("Скопировать ключ", systemImage: "doc.on.doc") {
                    copyStatus = client.copyPairing() ? "Скопировано" : "Сервер ещё не готов. Повторите позже."
                  }.buttonStyle(.borderedProminent).disabled(client.runtime.host == nil || !client.ready)
                  if !copyStatus.isEmpty { Text(copyStatus).font(.callout) }
                }.padding(20).frame(width: 320).fixedSize(horizontal: false, vertical: true)
                  .background(.regularMaterial).onDisappear { copyStatus = "" }
              }
            }

          }
        }
    }.defaultSize(width: 1180, height: 780)
      .windowToolbarStyle(.unified)
      .commands {
        CommandGroup(replacing: .newItem) {
          Button("Новый чат") { client.command("new") }.keyboardShortcut("n")
          Button("Поиск в чатах") { client.command("search") }.keyboardShortcut("f")
          Button("Обновить") { client.start() }.keyboardShortcut("r")
        }
        CommandGroup(replacing: .appSettings) {
          Button("Настройки…") { client.command("settings") }.keyboardShortcut(",")
        }
        CommandMenu("Разделы") {
          ForEach(
            Array(
              ["Чаты", "Агенты", "Активность", "Расписания", "Навыки", "Подключения"].enumerated()),
            id: \.offset
          ) { i, name in
            Button(name) {
              client.command(
                ["chats", "agents", "activity", "routines", "skills", "connections"][i])
            }.keyboardShortcut(KeyEquivalent(Character(String(i + 1))))
          }
        }
      }
  }
}
struct Browser: NSViewRepresentable {
  let client: LocalWindow
  func makeNSView(context: Context) -> WKWebView { client.web }
  func updateNSView(_ view: WKWebView, context: Context) {}
}
@MainActor
final class LocalWindow: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate,
  WKDownloadDelegate
{
  let web = WKWebView()
  @Published var failed = false
  let runtime = DesktopRuntime()
  @Published var pairing = false
  @Published var ready = false
  @Published var page = "chats"
  @Published var dark = false
  @Published var pending = 0
  @Published var unread = 0
  var local: Bool { runtime.installed || ProcessInfo.processInfo.environment["GLASSBOT_WATCH_LOCAL"] == "1" }
  @Published var recordings = false
  var profile: URL {
    FileManager.default.homeDirectoryForCurrentUser.appending(
      path: local ? "Library/Application Support/GlassBot/WatchLocal" : ".glasshouse")
  }
  // Mirror the restricted history scope in wristServer. Never expose the key to WebKit.
  func copyPairing() -> Bool {
    let env = runtime.environment
    guard local, endpoint != nil, !failed, let host = env["GLASSBOT_WATCH_IP"],
      let primary = env["GLASSBOT_WATCH_AGENT"], let others = env["GLASSBOT_WATCH_AGENTS"]
    else { return false }
    let agents = [primary] + others.components(separatedBy: ",")
    let folder = profile.appending(path: "watch")
    func digest(_ data: Data) -> String {
      SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
    guard let scope = try? JSONEncoder().encode(agents),
      let key = try? String(contentsOf: folder.appending(path: "secret-" + digest(scope).prefix(16)), encoding: .utf8),
      key.count == 64, key.allSatisfy(\.isHexDigit),
      let pem = try? String(contentsOf: folder.appending(path: "cert.pem"), encoding: .utf8),
      let der = Data(base64Encoded: pem.components(separatedBy: .newlines).filter { !$0.hasPrefix("---") }.joined())
    else { return false }
    NSPasteboard.general.clearContents()
    return NSPasteboard.general.setString([host, digest(der), key].joined(separator: "|"), forType: .string)
  }
  @Published var endpoint: URL?
  var attempt: Task<Void, Never>?
  override init() {
    super.init()
    let bridge = SidebarBridge()
    bridge.owner = self
    web.configuration.userContentController.add(bridge, name: "glassSidebar")
    web.configuration.userContentController.addUserScript(WKUserScript(
      source: "window.glassPairing = " + (local ? "true" : "false"),
      injectionTime: .atDocumentStart, forMainFrameOnly: true))
    web.configuration.userContentController.addUserScript(WKUserScript(
      source: "document.documentElement.classList.add('mac-client')", injectionTime: .atDocumentEnd,
      forMainFrameOnly: true))
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsMagnification = true
  }
  func start() {
    #if DEBUG
      if let folder = ProcessInfo.processInfo.environment["GLASSBOT_WATCH_PREVIEW"] {
        renderWatch(folder)
        return
      }
    #endif
    failed = false
    attempt?.cancel()
    attempt = Task {
      do { try await runtime.start() }
      catch { if !Task.isCancelled { failed = true }; return }
      for _ in 0..<30 {
        guard !Task.isCancelled else { return }
        let file = profile.appending(path: "run.json")
        var port = local ? 0 : 4317
        if let data = try? Data(contentsOf: file),
          let run = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let number = run["port"] as? Int
        {
          port = number
        }
        #if DEBUG
          if let override = ProcessInfo.processInfo.environment["GLASSBOT_PREVIEW_PORT"].flatMap(
            Int.init)
          {
            port = override
          }
        #endif
        if (1...65535).contains(port), let url = URL(string: "http://127.0.0.1:\(port)"),
          let (bytes, _) = try? await URLSession.shared.data(
            for: URLRequest(url: url.appending(path: "api/health"), timeoutInterval: 1)),
          let info = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
          info["app"] as? String == "glasshouse", !Task.isCancelled
        {
          endpoint = url
          web.load(URLRequest(url: url))
          return
        }
        try? await Task.sleep(for: .milliseconds(350))
      }
      failed = true
    }
  }
  func command(_ name: String) {
    web.callAsyncJavaScript(
      "window.dispatchEvent(new CustomEvent('glassbot-command',{detail:name}))",
      arguments: ["name": name], in: nil, in: .page, completionHandler: nil)
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if action.shouldPerformDownload && ["blob", "data"].contains(url.scheme ?? "") {
      decisionHandler(.download)
      return
    }
    if action.targetFrame?.isMainFrame == false
      || (action.targetFrame != nil && url.host == "127.0.0.1" && url.port == endpoint?.port
        && url.scheme == "http")
    {
      decisionHandler(.allow)
      return
    }
    if ["https", "http", "mailto"].contains(url.scheme ?? "")
      && (action.navigationType == .linkActivated || action.targetFrame == nil)
    {
      NSWorkspace.shared.open(url)
    }
    decisionHandler(.cancel)
  }
  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) { download.delegate = self }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    panel.begin { result in completionHandler(result == .OK ? panel.url : nil) }
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.begin { result in completionHandler(result == .OK ? panel.urls : nil) }
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { if (error as NSError).code != NSURLErrorCancelled { failed = true } }
  #if DEBUG
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      guard let out = ProcessInfo.processInfo.environment["GLASSBOT_RENDER"],
        ProcessInfo.processInfo.environment["GLASSBOT_PREVIEW_PORT"] != nil
      else { return }
      Task {
        for _ in 0..<25 {
          try? await Task.sleep(for: .milliseconds(300))
          if (try? await webView.evaluateJavaScript("!!document.querySelector('.chat-head')"))
            as? Bool == true
          {
            break
          }
        }
        try? await Task.sleep(for: .milliseconds(700))
        // Offscreen WebKit may suspend CSS animations before their first frame.
        _ = try? await webView.evaluateJavaScript(
          "document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1).forEach(a => a.finish()); true"
        )
        try? await Task.sleep(for: .milliseconds(180))
        if let img = try? await webView.takeSnapshot(configuration: nil),
          let data = img.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data)
        {
          try? bitmap.representation(using: .png, properties: [:])?.write(
            to: URL(fileURLWithPath: out).appending(path: "Original-Mac.png"))
        }
        renderWatch(out)
      }
    }
  #endif
}
#if DEBUG
  @MainActor func renderWatch(_ out: String) {
    func save(_ bitmap: NSBitmapImageRep, _ file: String) {
      try? bitmap.representation(using: .png, properties: [:])?.write(
        to: URL(fileURLWithPath: out).appending(path: file + ".png"))
    }
    let people = Directory.starters.agents
    let watch = HStack(spacing: 22) {
      ForEach(0..<3, id: \.self) { i in
        ZStack(alignment: .topTrailing) {
          Text("10:09").font(.system(size: 13, weight: .medium, design: .rounded))
            .padding(.trailing, 12).padding(.top, 8)
          WristPanel(
            person: people[i],
            caption: ["", "Агент работает…", "Ближайшее · 14:00"][i], busy: i == 1,
            choose: {}, talk: {}, record: {}, more: {}, details: {}, count: i == 1 ? 2 : 0,
            reminder: i == 2)
        }.padding(.horizontal, 5).frame(width: 162, height: 197).background(
          .black, in: RoundedRectangle(cornerRadius: 36)
        ).overlay(RoundedRectangle(cornerRadius: 36).stroke(.white.opacity(0.18), lineWidth: 2))
      }
    }.padding(26).background(Color(white: 0.085)).environment(\.colorScheme, .dark)
    let renderer = ImageRenderer(content: watch)
    renderer.scale = 3
    if let cg = renderer.cgImage { save(NSBitmapImageRep(cgImage: cg), "Watch-10") }
    NSApp.terminate(nil)
  }
#endif
