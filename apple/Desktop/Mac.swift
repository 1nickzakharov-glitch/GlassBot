import SwiftUI
import WebKit

@main struct Mac: App {
  @StateObject var client = LocalWindow()
  var body: some Scene {
    Window("GlassBot", id: "glassbot") {
      ZStack {
        Browser(client: client)
        if client.failed {
          ContentUnavailableView {
            Label("Нет связи с GlassBot", systemImage: "macwindow")
          } description: {
            Text("Запустите GlassBot.command в папке apple.")
          } actions: {
            Button("Повторить") { client.start() }
          }
          .background(.background)
        }
      }.frame(minWidth: 740, minHeight: 540).onAppear { client.start() }
    }.defaultSize(width: 1180, height: 780)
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
  var endpoint: URL?
  var attempt: Task<Void, Never>?
  override init() {
    super.init()
    web.appearance = NSAppearance(named: .aqua)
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
      for _ in 0..<24 {
        guard !Task.isCancelled else { return }
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(
          path: ".glasshouse/run.json")
        var port = 4317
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
          info["app"] as? String == "glasshouse"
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
        }.padding(.horizontal, 5).padding(.bottom, 4).frame(width: 162, height: 197).background(
          .black, in: RoundedRectangle(cornerRadius: 36)
        ).overlay(RoundedRectangle(cornerRadius: 36).stroke(.white.opacity(0.18), lineWidth: 2))
      }
    }.padding(26).background(Color(white: 0.085)).environment(\.colorScheme, .dark)
    let renderer = ImageRenderer(content: watch)
    renderer.scale = 3
    if let cg = renderer.cgImage { save(NSBitmapImageRep(cgImage: cg), "Watch-8") }
    NSApp.terminate(nil)
  }
#endif
