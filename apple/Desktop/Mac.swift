import AppKit
import SwiftUI

@main struct Mac: App {
  var body: some Scene {
    WindowGroup("GlassBot") { Desktop().preferredColorScheme(.dark) }.defaultSize(
      width: 1080, height: 730)
  }
}
struct Desktop: View {
  @State var data = Directory.starters
  @State var agent = "agent_assistant"
  @State var chat: String?
  @State var query = ""
  @State var drafts: [String: String] = [:]
  @State var error: String?
  @State var busy = false
  @State var creating = false
  @State var title = ""
  @State var connected = false
  @Environment(\.scenePhase) var phase
  var active: Conversation? { data.chats.first { $0.id == chat } }
  var current: Profile? { chat == nil ? data.profile(agent) : data.profile(active?.agent) }
  var key: String { chat ?? agent }
  var endpoint: URL {
    let file = FileManager.default.homeDirectoryForCurrentUser.appending(
      path: ".glasshouse/run.json")
    let run = (try? Data(contentsOf: file)).flatMap {
      try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
    }
    return URL(string: "http://127.0.0.1:\(run?["port"] as? Int ?? 4317)")!
  }
  var body: some View {
    HStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 7) {
          HStack {
            Text("GlassBot").font(.title.bold())
            Spacer()
            Button {
              creating = true
            } label: {
              Image(systemName: "square.and.pencil").font(.title3)
            }.help("Создать чат").disabled(current == nil || !connected)
          }.padding(.bottom, 10)
          HStack {
            Image(systemName: "magnifyingglass")
            TextField("Поиск", text: $query).textFieldStyle(.plain)
          }.padding(9).background(.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
          header("Агенты")
          ForEach(
            data.agents.filter {
              query.isEmpty || $0.face.name.localizedCaseInsensitiveContains(query)
            }
          ) { p in
            Button {
              select(p.id, data.chats.first { $0.agent == p.id }?.id)
            } label: {
              AgentRow(person: p).padding(6).background(
                current?.id == p.id && chat == nil ? Color.white.opacity(0.10) : .clear,
                in: RoundedRectangle(cornerRadius: 12))
            }
          }
          header("Чаты")
          ForEach(
            data.chats.filter {
              query.isEmpty || ($0.title + $0.preview).localizedCaseInsensitiveContains(query)
            }
          ) { c in
            Button {
              select(c.agent ?? "", c.id)
            } label: {
              ChatRow(chat: c, person: data.profile(c.agent)).padding(6).background(
                chat == c.id ? Color.blue.opacity(0.25) : .clear,
                in: RoundedRectangle(cornerRadius: 12))
            }
          }
        }.padding(18)
      }.safeAreaInset(edge: .bottom) {
        Button {
          NSWorkspace.shared.open(endpoint)
        } label: {
          Label("Полная версия и настройки", systemImage: "slider.horizontal.3").padding(16).frame(
            maxWidth: .infinity)
        }.background(.bar)
      }.frame(width: 286).background(Color(white:0.115)).buttonStyle(.plain)
      Divider()
      VStack(spacing: 0) {
        HStack {
          if let current {
            Buddy(face: current.face, busy: active?.active == true).frame(width: 38, height: 38)
          }
          VStack(alignment: .leading, spacing: 3) {
            Text(active?.title ?? current?.face.name ?? "GlassBot").font(.title3.bold())
            Text(active?.active == true ? active!.detail : current?.role ?? "Общая комната").font(
              .subheadline
            ).foregroundStyle(.secondary)
          }
          Spacer()
          Label(connected ? "На связи" : "Нет связи", systemImage: "circle.fill").font(.caption)
            .foregroundStyle(connected ? Color.mint : .orange)
        }.padding(20)
        Divider()
        Transcript(data: data, profile: current)
        if let error { Text(error).foregroundStyle(.orange).padding(8) }
        Composer(
          text: Binding(get: { drafts[key] ?? "" }, set: { drafts[key] = $0 }),
          prompt: "Сообщение · " + (current?.face.name ?? "Комната"), waiting: busy || !connected
        ) {
          Task { await request("send") }
        }.padding(20).frame(maxWidth: 760)
      }.background(Color(white: 0.075))
    }.frame(minWidth: 800, minHeight: 580)
      .alert("Новый чат", isPresented: $creating) {
        TextField("Название", text: $title)
        Button("Создать") { Task { await request("new") } }.disabled(
          title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        Button("Отмена", role: .cancel) {}
      }
      .task(id: phase) {
        #if DEBUG
          if let out = ProcessInfo.processInfo.environment["GLASSBOT_RENDER"] {
            data = .sample
            chat = "0"
            connected = true
            try? await Task.sleep(for: .milliseconds(900))
            if !Task.isCancelled { renderSamples(out) }
            return
          }
        #endif
        while !Task.isCancelled {
          if !busy { await request("read") }
          try? await Task.sleep(
            for: .seconds(phase == .active ? (active?.active == true ? 1 : 4) : 15))
        }
      }
  }
  func header(_ s: String) -> some View {
    Text(s).font(.headline).foregroundStyle(.secondary).padding(.top, 12).padding(.leading, 8)
  }
  @State private var version = 0
  func select(_ target: String, _ id: String?) {
    guard !busy else { return }
    version += 1
    chat = id
    agent = target
    data.messages = []
    Task { await request("read") }
  }
  func request(_ action: String) async {
    version += 1
    let start = version
    let origin = key
    if action != "read" { busy = true }
    defer { if action != "read" { busy = false } }
    var fields = ["action": action, "agent": agent]
    if action != "new" { fields["session"] = chat }
    if action == "new" { fields["title"] = title }
    if action == "send" { fields["text"] = drafts[key] }
    var req = URLRequest(url: endpoint.appending(path: "api/companion"), timeoutInterval: 6)
    req.httpMethod = "POST"
    req.setValue("1", forHTTPHeaderField: "x-glasshouse-request")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    do {
      req.httpBody = try JSONEncoder().encode(fields)
      let (bytes, res) = try await URLSession.shared.data(for: req)
      guard start == version else { return }
      guard (res as? HTTPURLResponse)?.statusCode == 200 else {
        error = "Чат недоступен. Обновите выбор."
        chat = nil
        data.messages = []
        return
      }
      let response = try JSONDecoder().decode(Directory.self, from: bytes)
      data = response
      chat = response.selected
      connected = true
      error = nil
      if action == "send" { drafts[origin] = "" }
      if action == "new" { title = "" }
      if chat == nil && data.profile(agent) == nil { agent = data.agents.first?.id ?? "" }
    } catch {
      if start == version && !Task.isCancelled {
        connected = false
        self.error = "Запустите GlassBot на этом Mac · npm start"
      }
    }
  }
}

#if DEBUG
  @MainActor func renderSamples(_ out: String) {
    guard
      let view = NSApp.windows.first(where: { $0.contentView?.bounds.width ?? 0 > 700 })?
        .contentView
    else { return }
    func save(_ bitmap: NSBitmapImageRep, _ file: String) {
      try? bitmap.representation(using: .png, properties: [:])?.write(
        to: URL(fileURLWithPath: out).appending(path: file + ".png"))
    }
    if let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
      view.cacheDisplay(in: view.bounds, to: bitmap)
      save(bitmap, "Mac")
    }
    let people = Directory.starters.agents
    let watch = HStack(spacing: 22) {
      ForEach(0..<3, id: \.self) { i in
        VStack(spacing: 3) {
          Text("10:09").font(.system(size: 12, weight: .medium)).frame(
            maxWidth: .infinity, alignment: .trailing
          ).padding(.trailing, 12)
          WristPanel(
            person: people[i],
            caption: ["План на сегодня", "Агент работает…", "Ближайшее · 14:00"][i], busy: i == 1,
            choose: {}, talk: {}, record: {}, more: {})
        }.padding(.horizontal, 9).padding(.vertical, 6).frame(width: 162, height: 197).background(
          .black, in: RoundedRectangle(cornerRadius: 36)
        ).overlay(RoundedRectangle(cornerRadius: 36).stroke(.white.opacity(0.18), lineWidth: 2))
      }
    }.padding(26).background(Color(white: 0.085)).environment(\.colorScheme, .dark)
    let renderer = ImageRenderer(content: watch)
    renderer.scale = 3
    if let cg = renderer.cgImage { save(NSBitmapImageRep(cgImage: cg), "Watch") }
    NSApp.terminate(nil)
  }
#endif
