import AVFoundation
import Combine
import SwiftUI

struct Recorder: View {
  @ObservedObject var store: LinkStore
  @Environment(\.dismiss) var dismiss
  let dictation: Bool
  let targetName: String
  let targetChat: String?
  let onSent: ((UUID) -> Void)?
  @State private var recorder: AVAudioRecorder?
  @State private var item: Capture
  @State private var paused = false
  @State private var starting = false
  @State private var started = false
  @State private var stopped = false
  @State private var visible = false
  @State private var elapsed = 0
  @State private var levels = Array(repeating: CGFloat(0.12), count: 9)
  @Environment(\.accessibilityReduceMotion) var reduce
  @Environment(\.scenePhase) var phase
  #if os(watchOS)
    let unit: CGFloat = 1
  #else
    let unit: CGFloat = 1.9
  #endif

  init(store: LinkStore, dictation: Bool = false, onSent: ((UUID) -> Void)? = nil) {
    self.store = store
    self.dictation = dictation
    self.onSent = onSent
    let chat = store.directory.chats.first { $0.id == store.thread }
    targetName = store.current?.face.name ?? store.face.name
    targetChat = chat?.title
    _item = State(initialValue: dictation
      ? Capture(kind: "dictation", text: "Голосовое поручение", agent: store.current?.id, session: store.thread)
      : Capture(kind: "audio", text: "Голосовая заметка"))
  }

  private var recordingURL: URL {
    dictation
      ? FileManager.default.temporaryDirectory.appending(path: item.id.uuidString + ".m4a")
      : item.file
  }
  private var yellow: Color { Color(red: 1, green: 0.79, blue: 0.05) }

  var body: some View {
    Group {
      if dictation { dictationBody } else { audioBody }
    }
    .onAppear {
      visible = true
      beginDictation()
    }
    .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
      guard dictation,
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
        AVAudioSession.InterruptionType(rawValue: raw) == .began
      else { return }
      stopDictation()
    }
    .onChange(of: phase) { _, next in
      if next == .active { beginDictation() }
      else if dictation { stopDictation() }
    }
    .onDisappear {
      visible = false
      starting = false
      if dictation { stopDictation() } else { finish() }
    }
  }

  private func beginDictation() {
    guard dictation, visible, !starting, !started else { return }
    starting = true
    Task { await start() }
  }

  private var waveAndBuddy: some View {
    HStack(spacing: 14 * unit) {
      HStack(spacing: 2 * unit) {
        ForEach(levels.indices, id: \.self) { i in
          Capsule().frame(width: 3 * unit, height: max(3, levels[i] * 32) * unit)
        }
      }.frame(width: 54 * unit, height: 54 * unit).background(.black.opacity(0.06), in: Circle())
      Buddy(face: store.face, busy: recorder != nil && !paused).frame(
        width: 54 * unit, height: 54 * unit)
    }
  }

  private var dictationBody: some View {
    VStack(spacing: 5) {
      waveAndBuddy
      Text(targetChat.map { targetName + " · " + $0 } ?? targetName).font(.headline).lineLimit(1)
      HStack(spacing: 5) {
        Text(stopped ? "Запись остановлена" : started ? "Запись" : "Включаем микрофон…")
        Text(String(format: "%02d:%02d", elapsed / 60, elapsed % 60))
          .monospacedDigit()
      }.font(.caption2.weight(.semibold))
      Button("Отправить", systemImage: "arrow.up.circle.fill") { sendDictation() }
        .buttonStyle(TransportStyle()).disabled(!started || item.agent == nil)
    }.padding(.horizontal, 8).frame(maxWidth: .infinity, maxHeight: .infinity)
      .foregroundStyle(.black).background(yellow.ignoresSafeArea())
  }

  private var audioBody: some View {
    VStack(spacing: 8 * unit) {
      waveAndBuddy
      if recorder == nil {
        VStack(spacing: 2) {
          Text("Аудиозаметка").font(.headline)
          Text("До 5 мин · без расшифровки").font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
        }
      } else {
      HStack {
        if recorder != nil {
          Text(paused ? "ПАУЗА" : "ЗАПИСЬ").font(.system(size: 10 * unit, weight: .bold)).padding(
            4 * unit
          ).foregroundStyle(.white).background(
            Color.red, in: RoundedRectangle(cornerRadius: 4 * unit))
        }
        Text(String(format: "%02d:%02d", elapsed / 60, elapsed % 60)).font(
          .system(size: 21 * unit, weight: .semibold, design: .rounded)
        ).monospacedDigit()
      }
      }
      HStack {
        if recorder == nil {
          Button {
            starting = true
            Task { await start() }
          } label: {
            Label("Записать", systemImage: "record.circle").frame(
              maxWidth: .infinity, minHeight: 38 * unit)
          }.disabled(starting)
        } else {
          Button {
            if paused {
              paused = !(recorder?.record() ?? false)
            } else {
              recorder?.pause()
              paused = true
            }
          } label: {
            Image(systemName: paused ? "play.fill" : "pause.fill").frame(
              maxWidth: .infinity, minHeight: 38 * unit)
          }
          .accessibilityLabel(paused ? "Продолжить" : "Пауза")
          Button {
            finish()
          } label: {
            Image(systemName: "checkmark").frame(maxWidth: .infinity, minHeight: 38 * unit)
          }
          .accessibilityLabel("Сохранить")
        }
      }.buttonStyle(TransportStyle()).font(.system(size: 15 * unit, weight: .semibold))
    }.frame(maxWidth: 180 * unit, maxHeight: .infinity).padding(.horizontal, 8)
      .frame(maxWidth: .infinity).foregroundStyle(.black).background(
        yellow.ignoresSafeArea()
      )
      .sensoryFeedback(.selection, trigger: paused)
      .sensoryFeedback(.success, trigger: recorder != nil) { old, new in old && !new }
  }
  func start() async {
    do {
      guard await AVAudioApplication.requestRecordPermission() else {
        store.problem = "Разрешите доступ к микрофону в настройках."
        dismiss()
        return
      }
      if dictation {
        for _ in 0..<30 where visible && starting && phase != .active {
          try await Task.sleep(for: .milliseconds(100))
        }
      }
      guard starting, visible else { return }
      if dictation && phase != .active {
        starting = false
        return
      }
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.record)
      try session.setActive(true)
      let audio = try AVAudioRecorder(
        url: recordingURL,
        settings: [
          AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
          AVEncoderBitRateKey: 32000,
        ])
      audio.isMeteringEnabled = true
      let limit: TimeInterval = dictation ? 50 : 300
      guard audio.record(forDuration: limit) else { throw URLError(.cannotCreateFile) }
      recorder = audio
      started = true
      starting = false
      while recorder != nil {
        if !paused {
          audio.updateMeters()
          levels.removeFirst()
          levels.append(
            reduce ? 0.35 : min(1, max(0.08, CGFloat(audio.averagePower(forChannel: 0) + 52) / 48)))
          elapsed = Int(audio.currentTime)
          if elapsed >= Int(limit) || !audio.isRecording {
            if dictation { stopDictation() } else { finish() }
            break
          }
        }
        try await Task.sleep(for: .milliseconds(paused ? 350 : 100))
      }
    } catch {
      try? AVAudioSession.sharedInstance().setActive(false)
      starting = false
      store.problem = error.localizedDescription
      dismiss()
    }
  }
  private func stopDictation() {
    guard let audio = recorder else { return }
    elapsed = max(elapsed, Int(audio.currentTime))
    recorder = nil
    audio.stop()
    stopped = true
    try? AVAudioSession.sharedInstance().setActive(false)
  }

  private func sendDictation() {
    guard started, item.agent != nil else { return }
    stopDictation()
    do {
      if !FileManager.default.fileExists(atPath: item.file.path) {
        try FileManager.default.moveItem(at: recordingURL, to: item.file)
      }
      guard store.add(item) else { return }
      onSent?(item.id)
      dismiss()
    } catch {
      store.problem = error.localizedDescription
    }
  }

  func finish() {
    guard let audio = recorder else { return }
    recorder = nil
    audio.stop()
    try? AVAudioSession.sharedInstance().setActive(false)
    if store.add(item) { onSent?(item.id) }
    dismiss()
  }
}
private struct TransportStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(
      .black.opacity(configuration.isPressed ? 0.18 : 0.08), in: Capsule())
  }
}
