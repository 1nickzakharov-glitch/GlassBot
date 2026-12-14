import AVFoundation
import SwiftUI

struct Recorder: View {
  @ObservedObject var store: LinkStore
  @Environment(\.dismiss) var dismiss
  @State private var recorder: AVAudioRecorder?
  @State private var item = Capture(kind: "audio", text: "Голосовая заметка")
  @State private var paused = false
  @State private var starting = false
  @State private var elapsed = 0
  @State private var levels = Array(repeating: CGFloat(0.12), count: 9)
  @Environment(\.accessibilityReduceMotion) var reduce
  #if os(watchOS)
    let unit: CGFloat = 1
  #else
    let unit: CGFloat = 1.9
  #endif
  var body: some View {
    VStack(spacing: 8 * unit) {
      HStack(spacing: 14 * unit) {
        HStack(spacing: 2 * unit) {
          ForEach(levels.indices, id: \.self) { i in
            Capsule().frame(width: 3 * unit, height: max(3, levels[i] * 32) * unit)
          }
        }.frame(width: 54 * unit, height: 54 * unit).background(.black.opacity(0.06), in: Circle())
        Buddy(face: store.face, busy: recorder != nil && !paused).frame(
          width: 54 * unit, height: 54 * unit)
      }
      HStack {
        if recorder != nil {
          Text(paused ? "ПАУЗА" : "LIVE").font(.system(size: 10 * unit, weight: .bold)).padding(
            4 * unit
          ).foregroundStyle(.white).background(
            Color.red, in: RoundedRectangle(cornerRadius: 4 * unit))
        }
        Text(String(format: "%02d:%02d", elapsed / 60, elapsed % 60)).font(
          .system(size: 21 * unit, weight: .semibold, design: .rounded)
        ).monospacedDigit()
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
        Color(red: 1, green: 0.79, blue: 0.05).ignoresSafeArea()
      )
      .sensoryFeedback(.selection, trigger: paused)
      .sensoryFeedback(.success, trigger: recorder != nil) { old, new in old && !new }
      .onDisappear {
        starting = false
        finish()
      }
  }
  func start() async {
    do {
      guard await AVAudioApplication.requestRecordPermission() else {
        store.problem = "Разрешите доступ к микрофону в настройках."
        dismiss()
        return
      }
      guard starting else { return }
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.record)
      try session.setActive(true)
      let audio = try AVAudioRecorder(
        url: item.file,
        settings: [
          AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
          AVEncoderBitRateKey: 32000,
        ])
      audio.isMeteringEnabled = true
      guard audio.record(forDuration: 300) else { throw URLError(.cannotCreateFile) }
      recorder = audio
      while recorder != nil {
        if !paused {
          audio.updateMeters()
          levels.removeFirst()
          levels.append(
            reduce ? 0.35 : min(1, max(0.08, CGFloat(audio.averagePower(forChannel: 0) + 52) / 48)))
          elapsed = Int(audio.currentTime)
          if elapsed >= 300 || !audio.isRecording {
            finish()
            break
          }
        }
        try await Task.sleep(for: .milliseconds(paused ? 350 : 100))
      }
    } catch {
      try? AVAudioSession.sharedInstance().setActive(false)
      store.problem = error.localizedDescription
      dismiss()
    }
  }
  func finish() {
    guard let audio = recorder else { return }
    recorder = nil
    audio.stop()
    try? AVAudioSession.sharedInstance().setActive(false)
    store.add(item)
    dismiss()
  }
}
private struct TransportStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(
      .black.opacity(configuration.isPressed ? 0.18 : 0.08), in: Capsule())
  }
}
