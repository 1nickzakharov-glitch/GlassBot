import AVFoundation
import SwiftUI
import WatchConnectivity
#if os(iOS)
  import Speech
  import UIKit
#endif

struct Capture: Codable, Identifiable {
  var id = UUID()
  var date = Date()
  var kind: String
  var text: String
  var agent: String?
  var session: String?
  var state = "waiting"
  var due: Date?
  var onPhone: Bool?
  var dictationRevision: Int?
  var statusText: String {
    if kind == "reminder", let due { return due.formatted(date: .abbreviated, time: .shortened) }
    if kind != "ask" && kind != "dictation" && pending { return "Сохранено на устройстве" }
    return result
  }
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
  @Published var directory = Directory.starters
  @Published var chosen: String?
  @Published var thread: String?
  var current: Profile? { directory.agents.first { $0.id == chosen } ?? directory.agents.first }
  func choose(_ id: String, chat: String? = nil) {
    chosen = id
    #if os(watchOS)
      UserDefaults.standard.set(id, forKey: "wristAgent")
      UserDefaults.standard.set(chat, forKey: "wristThread")
    #endif
    thread = chat
    if let current { updateFace(current.face) }
  }
  func replace(_ value: Directory) {
    directory = value
    if !value.agents.contains(where: { $0.id == chosen }) {
      chosen = nil
      thread = nil
    }
    if let thread, !value.chats.contains(where: { $0.id == thread }) { self.thread = nil }
    if let current { updateFace(current.face) }
  }
  @Published private(set) var face = AgentFace.cached()
  private func updateFace(_ value: AgentFace) {
    if face != value {
      face = value
      UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: "agentFace")
    }
    #if os(iOS)
      guard WCSession.isSupported() else { return }
      let session = WCSession.default
      let recent = entries.filter { $0.kind == "note" || $0.kind == "reminder" }.prefix(3).map {
        entry in
        var copy = entry
        copy.onPhone = true
        return copy
      }
      if session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
        let team = try? JSONEncoder().encode(directory.compact), team.count < 16000,
        let data = try? JSONEncoder().encode(value),
        let captures = try? JSONEncoder().encode(recent),
        session.applicationContext["team"] as? Data != team
          || session.applicationContext["face"] as? Data != data
          || session.applicationContext["recent"] as? Data != captures
      {
        try? session.updateApplicationContext(["team": team, "face": data, "recent": captures])
      }
    #endif
  }
  @Published var problem: String?
  private var locked = false
  private var player: AVAudioPlayer?
  #if os(iOS)
    @Published var pairing = Pairing.load()
    @Published var macOnline = false
    @Published var fullAccess = false
    @Published var historyAccess = false
    @Published var watchState = "Проверка связи…"
    @Published private(set) var watchBuild: String?
    func watchStatus() {
      let session = WCSession.default
      guard session.activationState == .activated else { return }
      if !session.isPaired || !session.isWatchAppInstalled || !session.isReachable {
        watchBuild = nil
      }
      watchState =
        !session.isPaired
        ? "Нет сопряжённых часов"
        : !session.isWatchAppInstalled
          ? "Часы в паре · GlassBot не установлен"
          : session.isReachable ? "GlassBot на связи" : "GlassBot установлен · откройте на часах"
      if session.isPaired && session.isWatchAppInstalled {
        if session.isReachable && watchBuild == nil {
          session.sendMessage(["requestBuild": true], replyHandler: nil, errorHandler: nil)
        }
        watchState += watchBuild.map { " · сборка \($0)" } ?? " · сборка не проверена"
      }
      #if DEBUG
        if ProcessInfo.processInfo.environment["GLASSBOT_RENDER"] == "1" {
          try? watchState.write(
            to: URL.cachesDirectory.appending(path: "watch-state.txt"), atomically: true,
            encoding: .utf8)
        }
      #endif
    }
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
      Task { @MainActor in self.watchStatus() }
    }
    private var nextProfile = Date.distantPast
    private var sending = Set<UUID>()
    private var retryAfter: [UUID: Date] = [:]
    private var dictations: [UUID: (UUID, SFSpeechRecognitionTask)] = [:]
    @Published private(set) var transcripts: [String: String] = UserDefaults.standard.dictionary(forKey: "audioTranscripts") as? [String: String] ?? [:]
    @Published private(set) var transcriptionStatus: [UUID: String] = [:]
    @Published private(set) var dictationAvailability = "Русское распознавание не проверено"
    private var transcriptions: [UUID: (UUID, SFSpeechRecognitionTask)] = [:]

    func checkDictationAvailability() {
      guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
        dictationAvailability = "Нет разрешения на распознавание речи"
        return
      }
      guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ru-RU")),
        recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
        dictationAvailability = "Русское распознавание на устройстве недоступно"
        return
      }
      dictationAvailability = "Русское распознавание на устройстве доступно"
    }

    func enableDictation() {
      SFSpeechRecognizer.requestAuthorization { status in
        Task { @MainActor in
          self.checkDictationAvailability()
          self.problem = status == .authorized
            ? self.dictationAvailability
            : "Доступ к распознаванию речи не разрешён. Проверьте настройки iPhone."
        }
      }
    }

    func recognizeDictation(_ id: UUID) {
      guard dictations[id] == nil, var item = entries.first(where: { $0.id == id }),
        item.kind == "dictation" else { return }
      func fail(_ message: String) {
        item.dictationRevision = (item.dictationRevision ?? 0) + 1
        item.state = "error"
        item.result = message
        save(item)
        transmit(item)
      }
      guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
        fail("Включите диктовку RU на iPhone и повторите в истории")
        return
      }
      guard FileManager.default.fileExists(atPath: item.file.path) else {
        fail("Аудио недоступно на iPhone")
        return
      }
      guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ru-RU")),
        recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
        fail("Русское распознавание на устройстве недоступно. Повторите позже")
        return
      }
      item.state = "waiting"
      item.dictationRevision = (item.dictationRevision ?? 0) + 1
      item.result = "Распознавание на iPhone"
      save(item)
      transmit(item)
      let request = SFSpeechURLRecognitionRequest(url: item.file)
      request.requiresOnDeviceRecognition = true
      request.shouldReportPartialResults = false
      let token = UUID()
      let task = recognizer.recognitionTask(with: request) { result, error in
        let final = result?.isFinal == true ? result?.bestTranscription.formattedString : nil
        guard final != nil || error != nil else { return }
        Task { @MainActor in self.finishDictation(id, token: token, text: final) }
      }
      dictations[id] = (token, task)
      Task { @MainActor in
        try? await Task.sleep(for: .seconds(90))
        self.finishDictation(id, token: token, text: nil, timeout: true)
      }
    }

    private func finishDictation(_ id: UUID, token: UUID, text: String?, timeout: Bool = false) {
      guard let active = dictations[id], active.0 == token,
        var item = entries.first(where: { $0.id == id }), item.kind == "dictation" else { return }
      dictations[id] = nil
      active.1.cancel()
      let words = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      item.dictationRevision = (item.dictationRevision ?? 0) + 1
      if words.isEmpty {
        item.state = "error"
        item.result = timeout ? "Время распознавания истекло. Повторите на iPhone" : "Не удалось распознать речь. Повторите на iPhone"
      } else {
        item.kind = "ask"
        item.text = words
        item.state = "waiting"
        item.result = "Распознано на iPhone · в очереди"
      }
      save(item)
      transmit(item)
      if item.kind == "ask" { sync() }
    }

    func transcribeAudio(_ id: UUID) {
      guard transcriptions[id] == nil, let item = entries.first(where: { $0.id == id }), item.kind == "audio" else { return }
      guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
        transcriptionStatus[id] = "Включите диктовку RU в разделе «Ещё»"
        return
      }
      guard FileManager.default.fileExists(atPath: item.file.path),
        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ru-RU")),
        recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
        transcriptionStatus[id] = "Аудио или русское распознавание на устройстве недоступно"
        return
      }
      transcriptionStatus[id] = "Расшифровка на iPhone…"
      let request = SFSpeechURLRecognitionRequest(url: item.file)
      request.requiresOnDeviceRecognition = true
      request.shouldReportPartialResults = false
      let token = UUID()
      let task = recognizer.recognitionTask(with: request) { result, error in
        let final = result?.isFinal == true ? result?.bestTranscription.formattedString : nil
        guard final != nil || error != nil else { return }
        Task { @MainActor in self.finishAudioTranscription(id, token: token, text: final) }
      }
      transcriptions[id] = (token, task)
      Task { @MainActor in
        try? await Task.sleep(for: .seconds(180))
        self.finishAudioTranscription(id, token: token, text: nil)
      }
    }

    private func finishAudioTranscription(_ id: UUID, token: UUID, text: String?) {
      guard let active = transcriptions[id], active.0 == token else { return }
      transcriptions[id] = nil
      active.1.cancel()
      let words = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard !words.isEmpty else {
        transcriptionStatus[id] = "Не удалось расшифровать запись. Длинные записи могут не поддерживаться; попробуйте снова."
        return
      }
      transcripts[id.uuidString] = words
      UserDefaults.standard.set(transcripts, forKey: "audioTranscripts")
      transcriptionStatus[id] = "Расшифровано на iPhone"
    }
  #endif

  #if os(watchOS)
    private var reportedBuild = false
    private func reportBuild() {
      let session = WCSession.default
      guard session.activationState == .activated, session.isReachable else {
        reportedBuild = false
        return
      }
      guard !reportedBuild,
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
        !build.isEmpty
      else { return }
      reportedBuild = true
      session.sendMessage(["watchBuild": build], replyHandler: nil) { _ in
        Task { @MainActor in self.reportedBuild = false }
      }
    }
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
      Task { @MainActor in self.reportBuild() }
    }
  #endif

  #if DEBUG
    init(sample: Directory) {
      super.init()
      directory = sample
      face = sample.agents[0].face
    }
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
    #if os(watchOS)
      if let data = UserDefaults.standard.data(forKey: "wristTeam"),
        let team = try? JSONDecoder().decode(Directory.self, from: data), !team.agents.isEmpty
      {
        directory = team
      }
      if let id = UserDefaults.standard.string(forKey: "wristAgent"), directory.profile(id) != nil {
        chosen = id
        thread = UserDefaults.standard.string(forKey: "wristThread")
      }
    #endif
    #if os(iOS)
      for var item in entries where item.kind == "dictation" && item.state != "error" {
        item.state = "error"
        item.result = "Распознавание прервано · повторите на iPhone"
        item.dictationRevision = (item.dictationRevision ?? 0) + 1
        save(item)
      }
    #endif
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
      if let current = next[index].dictationRevision, (item.dictationRevision ?? 0) < current { return }
      if next[index].kind == "ask" && item.kind == "dictation" { return }
      guard next[index].pending || next[index].kind == "dictation" else { return }
      next[index] = item
    } else {
      next.insert(item, at: next.firstIndex(where: { $0.date < item.date }) ?? next.endIndex)
    }
    do {
      try JSONEncoder().encode(next).write(
        to: Self.archive, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      entries = next
      #if os(iOS)
        if item.kind == "note" || item.kind == "reminder" { updateFace(face) }
      #else
        Brief(
          dates: Array(next.compactMap(\.due).filter { $0 > Date() }.sorted().prefix(12)),
          tasks: next.filter { $0.kind == "ask" && $0.pending }.count
        ).publish()
      #endif
    } catch { problem = error.localizedDescription }
  }

  @discardableResult func add(_ item: Capture) -> Bool {
    var item = item
    if item.kind == "ask" {
      if item.agent == nil {
        item.agent = current?.id
        item.session = thread
      }
      if let name = current?.face.name { item.result = "В очереди · " + name }
    }
    save(item)
    guard entries.contains(where: { $0.id == item.id }) else { return false }
    sync()
    return true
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
      if local.kind == "dictation" { recognizeDictation(local.id) } else { sync() }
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
        nextProfile = Date().addingTimeInterval(20)
        Task {
          do {
            let response = try await pairing.post(Capture(kind: "profile", text: ""))
            if self.pairing?.token == pairing.token {
              macOnline = true
              fullAccess = response.phoneUI == true
              historyAccess = response.history == true
              if !historyAccess, let id = response.agentId {
                replace(
                  Directory(agents: [
                    Profile(id: id, role: "Личное подключение", face: response.profile)
                  ]))
              } else if let list = try? await pairing.workspace([:]),
                self.pairing?.token == pairing.token
              {
                replace(list)
              } else if self.pairing?.token == pairing.token {
                updateFace(response.profile)
              }
            }
          } catch {
            macOnline = false
            if force { problem = "Не удалось подключиться. Проверьте Mac и ключ." }
          }
        }
      }
      for item in entries.reversed() where item.pending && item.kind != "dictation" && !sending.contains(item.id) {
        guard sending.count < 3 else { break }
        if let time = retryAfter[item.id], time > Date() { continue }
        sending.insert(item.id)
        Task {
          defer { sending.remove(item.id) }
          var updated = item
          do {
            let response = try await pairing.post(item)
            guard self.pairing?.token == pairing.token else { return }
            if item.agent == current?.id { updateFace(response.profile) }
            macOnline = true
            retryAfter[item.id] = nil
            updated.result = response.result
            updated.state = response.state
          } catch let issue as URLError where issue.code == .noPermissionsToReadFile {
            retryAfter[item.id] = Date().addingTimeInterval(120)
            updated.result = "Нет доступа · проверьте агента и ключ"
          } catch {
            macOnline = false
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
      for item in entries.reversed()
      where item.pending && (item.kind == "ask" || item.onPhone != true) {
        if (item.kind == "audio" || item.kind == "dictation") && item.onPhone != true {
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
    #if os(iOS)
      guard session.isPaired && session.isWatchAppInstalled else { return }
    #endif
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
        Task { @MainActor in self.reportBuild() }
      #else
        Task { @MainActor in
          self.watchStatus()
          self.updateFace(self.face)
          for item in self.entries where item.kind == "dictation" && item.state == "error" {
            self.transmit(item)
          }
        }
      #endif
      Task { @MainActor in self.sync() }
    }
  }
  nonisolated func session(
    _ session: WCSession, didReceiveApplicationContext context: [String: Any]
  ) {
    #if os(watchOS)
      if let data = context["recent"] as? Data,
        let items = try? JSONDecoder().decode([Capture].self, from: data)
      {
        Task { @MainActor in
          for item in items where !self.entries.contains(where: { $0.id == item.id }) {
            self.save(item)
          }
        }
      }
      if let data = context["team"] as? Data,
        let team = try? JSONDecoder().decode(Directory.self, from: data)
      {
        Task { @MainActor in
          // Cache only identities for offline startup, never transcript previews.
          let roster = Directory(agents: team.agents)
          UserDefaults.standard.set(try? JSONEncoder().encode(roster), forKey: "wristTeam")
          self.replace(team)
          if let id = self.chosen, let saved = UserDefaults.standard.string(forKey: "wristThread"),
            team.chats.contains(where: { $0.id == saved && $0.agent == id })
          {
            self.thread = saved
          }
        }
        return
      }
      if let data = context["face"] as? Data,
        let face = try? JSONDecoder().decode(AgentFace.self, from: data)
      {
        Task { @MainActor in self.updateFace(face) }
      }
    #endif
  }
  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    if let data = message["capture"] as? Data { Task { @MainActor in self.receive(data) } }
    #if os(watchOS)
      if message["requestBuild"] as? Bool == true {
        Task { @MainActor in
          self.reportedBuild = false
          self.reportBuild()
        }
      }
    #else
      if let build = message["watchBuild"] as? String, !build.isEmpty {
        Task { @MainActor in
          guard session.activationState == .activated, session.isPaired,
            session.isWatchAppInstalled, session.isReachable else { return }
          self.watchBuild = build
          self.watchStatus()
        }
      }
    #endif
  }
  nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    self.session(session, didReceiveMessage: userInfo)
  }
  #if os(iOS)
    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
      Task { @MainActor in
        self.watchStatus()
        self.updateFace(self.face)
      }
    }
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
      guard let data = file.metadata?["capture"] as? Data,
        let item = try? JSONDecoder().decode(Capture.self, from: data), item.kind == "audio" || item.kind == "dictation"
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
              if (item.kind == "audio" || item.kind == "dictation" || item.kind == "ask") && FileManager.default.fileExists(atPath: item.file.path) {
                Button("Слушать", systemImage: "play.fill") { store.play(item) }
              }
              #if os(iOS)
                if item.kind == "dictation" {
                  Button("Повторить распознавание") { store.recognizeDictation(item.id) }
                }
                if item.kind == "audio" && FileManager.default.fileExists(atPath: item.file.path) {
                  Button("Расшифровать") { store.transcribeAudio(item.id) }
                  Text("Длинные записи до 5 минут могут не поддерживаться распознаванием на устройстве.")
                    .font(.caption).foregroundStyle(.secondary)
                  if let status = store.transcriptionStatus[item.id] {
                    Text(status).font(.caption).foregroundStyle(.secondary)
                  }
                  if let text = store.transcripts[item.id.uuidString] {
                    Text(text).textSelection(.enabled)
                    Button("Скопировать текст") { UIPasteboard.general.string = text }
                  }
                }
              #endif
              Divider()
              Text(item.statusText).foregroundStyle(item.state == "error" ? .orange : .mint)
              if item.pending && item.kind == "ask" {
                Button("Обновить") { store.sync(force: true) }
              }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
          }
        } label: {
          VStack(alignment: .leading) {
            Label(item.text, systemImage: item.icon).lineLimit(2)
            Text(item.statusText).font(.caption).foregroundStyle(.secondary).lineLimit(2)
          }
        }
      }
    }.navigationTitle("История")
  }
}
