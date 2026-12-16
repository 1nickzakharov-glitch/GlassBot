import SwiftUI
import WebKit

struct Destination: Identifiable {
  let id, title, symbol: String
  init(_ id: String, _ title: String, _ symbol: String) {
    self.id = id
    self.title = title
    self.symbol = symbol
  }
  static let pages = [
    Destination("chats", "Чаты", "bubble.left.and.bubble.right"),
    Destination("agents", "Агенты", "person.2"),
    Destination("activity", "Активность", "tray"),
    Destination("routines", "Расписания", "calendar"),
    Destination("skills", "Навыки", "sparkles"),
    Destination("connections", "Подключения", "cable.connector"),
  ]
  static let settings = Destination("settings", "Настройки", "gearshape")
}

struct MacSidebar: View {
  @ObservedObject var client: LocalWindow
  let compact: Bool
  var body: some View {
    VStack(spacing: 0) {
      List(selection: Binding<String?>(
        get: { client.page }, set: { if let id = $0 { client.command(id) } })
      ) {
        ForEach(Destination.pages) { page in
          row(page).badge(page.id == "activity" ? client.pending : page.id == "chats" ? client.unread : 0)
        }
      }.listStyle(.sidebar).scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 40)
      if client.local {
        Button { client.recordings = true } label: {
          row(Destination("recordings", "Аудиозаметки", "waveform"))
        }.buttonStyle(.plain).padding(.horizontal, 10).padding(.bottom, 4)
      }
      Divider().padding(.horizontal, 10)
      VStack(spacing: 3) {
        Button { client.command("theme") } label: {
          row(Destination("theme", client.dark ? "Светлая тема" : "Тёмная тема",
                          client.dark ? "sun.max" : "moon"))
        }
        Button { client.command("settings") } label: {
          row(Destination.settings).background(
            client.page == "settings" ? Color.primary.opacity(0.09) : .clear,
            in: RoundedRectangle(cornerRadius: 9))
        }
      }.buttonStyle(.plain).padding(10)
    }
    .frame(width: compact ? 66 : 184)
    .background(.regularMaterial)
  }
  func row(_ page: Destination) -> some View {
    HStack(spacing: 10) {
      Image(systemName: page.symbol)
        .font(.system(size: 17, weight: .medium)).frame(width: 24, height: 24)
        .symbolVariant(client.page == page.id ? .fill : .none)
      if !compact { Text(page.title).font(.system(size: 14)).lineLimit(1) }
    }
    .padding(.horizontal, compact ? 0 : 4)
    .frame(maxWidth: .infinity, minHeight: 38, alignment: compact ? .center : .leading)
    .contentShape(Rectangle()).help(page.title).accessibilityLabel(page.title)
  }
}

// Only the local top-level page can update navigation or request the native pairing popover.
final class SidebarBridge: NSObject, WKScriptMessageHandler {
  weak var owner: LocalWindow?
  @MainActor func userContentController(_ controller: WKUserContentController,
                                        didReceive message: WKScriptMessage) {
    guard let client = owner, let port = client.endpoint?.port, message.frameInfo.isMainFrame,
          message.frameInfo.securityOrigin.host == "127.0.0.1",
          message.frameInfo.securityOrigin.port == port else { return }
    if message.body as? String == "pair", client.local { client.pairing = true; return }
    guard let state = message.body as? [String: Any], let page = state["view"] as? String,
          (Destination.pages + [.settings]).contains(where: { $0.id == page }) else { return }
    client.page = page
    client.dark = state["dark"] as? Bool ?? false
    client.pending = state["pending"] as? Int ?? 0
    client.unread = state["unread"] as? Int ?? 0
    client.ready = true
  }
}

import AVFoundation

struct RecordingsView: View {
  let folder: URL
  @Environment(\.dismiss) var dismiss
  @State private var recordings: [URL] = []
  @State private var player: AVAudioPlayer?
  @State private var message = ""
  private func reload() {
    let urls = (try? FileManager.default.contentsOfDirectory(at: folder,
      includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey])) ?? []
    recordings = urls.filter { url in
      guard url.pathExtension == "m4a", UUID(uuidString: url.deletingPathExtension().lastPathComponent) != nil,
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]) else { return false }
      return values.isRegularFile == true && values.isSymbolicLink != true
    }.sorted { date($0) > date($1) }
  }
  private func date(_ url: URL) -> Date {
    (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Label("Аудиозаметки", systemImage: "waveform").font(.title2.bold())
        Spacer()
        Button("Обновить", systemImage: "arrow.clockwise") { reload() }.labelStyle(.iconOnly)
        Button("Готово") { dismiss() }.keyboardShortcut(.defaultAction)
      }
      Text("Записи с iPhone и Apple Watch. Для расшифровки откройте «Ещё» → «История записей» на iPhone.")
        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      List(recordings, id: \.self) { url in
        HStack(spacing: 12) {
          Image(systemName: "waveform").font(.title2).foregroundStyle(.black)
            .frame(width: 36, height: 36).background(.yellow, in: RoundedRectangle(cornerRadius: 10))
          Text(date(url).formatted(date: .abbreviated, time: .standard)).monospacedDigit()
          Spacer()
          Button("Слушать", systemImage: "play.fill") {
            player?.stop()
            player = try? AVAudioPlayer(contentsOf: url)
            message = player?.play() == true ? "" : "Не удалось воспроизвести запись."
          }
          Button("Стоп", systemImage: "stop.fill") { player?.stop(); player = nil }
            .labelStyle(.iconOnly).disabled(player?.url != url)
        }.padding(.vertical, 6).buttonStyle(.bordered)
      }.overlay {
        if recordings.isEmpty { ContentUnavailableView("Пока нет записей", systemImage: "waveform") }
      }
      if !message.isEmpty { Text(message).foregroundStyle(.orange) }
    }.padding(22).frame(width: 520, height: 380).onAppear { reload() }
      .onDisappear { player?.stop() }
  }
}
