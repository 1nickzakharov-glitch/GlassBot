import AVFoundation
import SwiftUI
import WatchConnectivity

struct AgentFace: Codable, Equatable {
  struct Eye: Codable, Equatable {
    let x, y, width, height, angle: Double
  }
  let name, shape, color: String
  let eyes: [Eye]
  static let starter = AgentFace(
    name: "Ассистент", shape: "circle", color: "#53baa7",
    eyes: [
      Eye(x: 19.3, y: 20.65, width: 4.7, height: 9.4, angle: 18),
      Eye(x: 12.2, y: 19.1, width: 3.6, height: 7.7, angle: 23),
    ])
  static func cached() -> AgentFace {
    guard let data = UserDefaults.standard.data(forKey: "agentFace"),
      let face = try? JSONDecoder().decode(Self.self, from: data)
    else { return .starter }
    return face
  }
}

struct Capture: Codable, Identifiable {
  var id = UUID()
  var date = Date()
  let kind: String
  let text: String
  var state = "waiting"
  var onPhone: Bool?
  var result = "В очереди"
  var pending: Bool { !["done", "error"].contains(state) }
  var icon: String {
    ["audio": "waveform", "note": "note.text", "reminder": "bell.fill"][kind] ?? "bubble.left.fill"
  }
  var file: URL { URL.documentsDirectory.appending(path: id.uuidString + ".m4a") }
}

@MainActor final class LinkStore: NSObject, ObservableObject, WCSessionDelegate {
  static let archive = URL.documentsDirectory.appending(path: "captures.json")
  @Published private(set) var entries: [Capture] = []
  @Published private(set) var face = AgentFace.cached()
  private func updateFace(_ value: AgentFace) {
    if face != value {
      face = value
      UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: "agentFace")
    }
    #if os(iOS)
      let session = WCSession.default
      if session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
        let data = try? JSONEncoder().encode(value),
        session.applicationContext["face"] as? Data != data
      {
        try? session.updateApplicationContext(["face": data])
      }
    #endif
  }
  @Published var problem: String?
  private var locked = false
  private var player: AVAudioPlayer?
  #if os(iOS)
    @Published var pairing = Pairing.load()
    private var nextProfile = Date.distantPast
    private var sending = Set<UUID>()
    private var retryAfter: [UUID: Date] = [:]
  #endif

  override init() {
    super.init()
    if FileManager.default.fileExists(atPath: Self.archive.path) {
      do {
        entries = try JSONDecoder().decode([Capture].self, from: Data(contentsOf: Self.archive))
      } catch {
        locked = true
        problem = "История недоступна. Перезапустите после разблокировки."
        return
      }
    }
    if WCSession.isSupported() {
      WCSession.default.delegate = self
      WCSession.default.activate()
    }
  }

  func play(_ item: Capture) {
    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback)
      try session.setActive(true)
      player = try AVAudioPlayer(contentsOf: item.file)
      if player?.play() != true { problem = "Не удалось начать воспроизведение" }
    } catch { problem = error.localizedDescription }
  }

  func save(_ item: Capture) {
    guard !locked else {
      problem = "История недоступна"
      return
    }
    var next = entries
    if let index = next.firstIndex(where: { $0.id == item.id }) {
      guard next[index].pending else { return }
      next[index] = item
    } else {
      next.insert(item, at: 0)
    }
    do {
      try JSONEncoder().encode(next).write(
        to: Self.archive, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      entries = next
    } catch { problem = error.localizedDescription }
  }

  func add(_ item: Capture) {
    save(item)
    sync()
  }

  private func receive(_ data: Data) {
    guard let item = try? JSONDecoder().decode(Capture.self, from: data) else { return }
    #if os(iOS)
      if let known = entries.first(where: { $0.id == item.id }) {
        transmit(known)
        sync()
        return
      }
      var local = item
      local.onPhone = true
      local.result = pairing == nil ? "На iPhone · подключите Mac" : "На iPhone"
      save(local)
      if entries.contains(where: { $0.id == local.id }) { transmit(local) }
      sync()
    #else
      if item.kind != "audio" || FileManager.default.fileExists(atPath: item.file.path) {
        save(item)
      }
    #endif
  }

  func sync(force: Bool = false) {
    #if os(iOS)
      guard let pairing else { return }
      if force { retryAfter.removeAll() }
      if force || nextProfile < Date() {
        nextProfile = Date().addingTimeInterval(60)
        Task {
          do {
            let response = try await pairing.post(Capture(kind: "profile", text: ""))
            if self.pairing?.token == pairing.token { updateFace(response.profile) }
          } catch {
            if force { problem = "Не удалось подключиться. Проверьте Mac и ключ." }
          }
        }
      }
      for item in entries.reversed() where item.pending && !sending.contains(item.id) {
        guard sending.count < 3 else { break }
        if let time = retryAfter[item.id], time > Date() { continue }
        sending.insert(item.id)
        Task {
          defer { sending.remove(item.id) }
          var updated = item
          do {
            let response = try await pairing.post(item)
            guard self.pairing?.token == pairing.token else { return }
            updateFace(response.profile)
            retryAfter[item.id] = nil
            updated.result = response.result
            updated.state = response.state
          } catch {
            retryAfter[item.id] = Date().addingTimeInterval(16)
            updated.result =
              (error as? URLError)?.code == .badServerResponse
              ? "Проверьте ключ подключения" : "Жду подключения к Mac"
          }
          if updated.result != item.result || updated.state != item.state {
            save(updated)
            transmit(updated)
          }
        }
      }
    #else
      guard WCSession.default.activationState == .activated else { return }
      for item in entries.reversed() where item.pending {
        if item.kind == "audio" && item.onPhone != true {
          let session = WCSession.default
          guard !session.outstandingFileTransfers.contains(where: { $0.file.fileURL == item.file }),
            let data = try? JSONEncoder().encode(item)
          else { continue }
          session.transferFile(item.file, metadata: ["capture": data])
        } else {
          transmit(item)
        }
      }
    #endif
  }

  private func transmit(_ item: Capture) {
    guard WCSession.isSupported(), let data = try? JSONEncoder().encode(item) else { return }
    let session = WCSession.default
    guard session.activationState == .activated else { return }
    let packet = ["capture": data]
    if session.isReachable {
      session.sendMessage(packet, replyHandler: nil) { _ in
        session.transferUserInfo(packet)
      }
    } else if !session.outstandingUserInfoTransfers.contains(where: {
      $0.userInfo["capture"] as? Data == data
    }) {
      session.transferUserInfo(packet)
    }
  }

  nonisolated func session(
    _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?
  ) {
    if state == .activated {
      #if os(watchOS)
        self.session(session, didReceiveApplicationContext: session.receivedApplicationContext)
      #else
        Task { @MainActor in self.updateFace(self.face) }
      #endif
      Task { @MainActor in self.sync() }
    }
  }
  nonisolated func session(
    _ session: WCSession, didReceiveApplicationContext context: [String: Any]
  ) {
    #if os(watchOS)
      if let data = context["face"] as? Data,
        let face = try? JSONDecoder().decode(AgentFace.self, from: data)
      {
        Task { @MainActor in self.updateFace(face) }
      }
    #endif
  }
  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    if let data = message["capture"] as? Data { Task { @MainActor in self.receive(data) } }
  }
  nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    self.session(session, didReceiveMessage: userInfo)
  }
  #if os(iOS)
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
      guard let data = file.metadata?["capture"] as? Data,
        let item = try? JSONDecoder().decode(Capture.self, from: data), item.kind == "audio"
      else { return }
      do {
        if !FileManager.default.fileExists(atPath: item.file.path) {
          try FileManager.default.copyItem(at: file.fileURL, to: item.file)
        }
        Task { @MainActor in self.receive(data) }
      } catch { Task { @MainActor in self.problem = error.localizedDescription } }
    }
  #endif
}

struct Buddy: View {
  @Environment(\.accessibilityReduceMotion) var reduce
  @State private var lift = false
  let face: AgentFace
  var busy: Bool
  var body: some View {
    let rgb = UInt64(face.color.dropFirst(), radix: 16) ?? 0x53baa7
    let tint = Color(
      red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
      blue: Double(rgb & 255) / 255)
    GeometryReader { proxy in
      let unit = min(proxy.size.width, proxy.size.height) / 48
      ZStack(alignment: .topLeading) {
        Image("Agent-" + face.shape).resizable().renderingMode(.template)
          .foregroundStyle(tint)
          .overlay(
            LinearGradient(
              colors: [.white.opacity(0.1), .clear], startPoint: .top, endPoint: .center
            )
            .mask(Image("Agent-" + face.shape).resizable()))
        ForEach(face.eyes.indices, id: \.self) { index in
          let eye = face.eyes[index]
          Capsule().fill(.white).frame(width: unit * eye.width, height: unit * eye.height)
            .rotationEffect(.degrees(eye.angle))
            .position(x: unit * eye.x, y: unit * eye.y)
        }
      }.frame(width: 48 * unit, height: 48 * unit)
    }.aspectRatio(1, contentMode: .fit)
      .rotationEffect(.degrees(reduce ? 0 : (lift ? 1.5 : -1.5)), anchor: .bottom)
      .offset(y: !reduce && lift ? -3 : 0)
      .animation(
        reduce ? nil : .easeInOut(duration: busy ? 0.55 : 1.9).repeatForever(), value: lift
      )
      .onAppear { lift = true }
      .accessibilityHidden(true)
  }
}

struct History: View {
  @ObservedObject var store: LinkStore
  var body: some View {
    List {
      if store.entries.isEmpty {
        Text("Здесь появятся заметки и ответы агента.").foregroundStyle(.secondary)
      }
      ForEach(store.entries) { item in
        NavigationLink {
          let item = store.entries.first(where: { $0.id == item.id }) ?? item
          ScrollView {
            VStack(alignment: .leading, spacing: 12) {
              Text(item.date.formatted()).font(.caption).foregroundStyle(.secondary)
              Text(item.text)
              if item.kind == "audio" {
                Button("Слушать", systemImage: "play.fill") { store.play(item) }
              }
              Divider()
              Text(item.result).foregroundStyle(item.state == "error" ? .orange : .mint)
              if item.pending { Button("Обновить") { store.sync(force: true) } }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
          }
        } label: {
          VStack(alignment: .leading) {
            Label(item.text, systemImage: item.icon).lineLimit(2)
            Text(item.result).font(.caption).foregroundStyle(.secondary).lineLimit(2)
          }
        }
      }
    }.navigationTitle("История")
  }
}
