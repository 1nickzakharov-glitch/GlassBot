import AVFoundation
import SwiftUI
import UserNotifications
import WatchKit

@main struct Wrist: App {
  @StateObject var link = LinkStore()
  @Environment(\.scenePhase) var phase
  var body: some Scene {
    WindowGroup {
      NavigationStack { Home(store: link) }
        .task(id: phase) {
          while phase == .active && !Task.isCancelled {
            link.sync()
            try? await Task.sleep(for: .seconds(6))
          }
        }
        .alert(
          "GlassBot",
          isPresented: Binding(get: { link.problem != nil }, set: { _ in link.problem = nil })
        ) {
          Button("ОК") {}
        } message: {
          Text(link.problem ?? "")
        }
    }
  }
}

struct Home: View {
  @ObservedObject var store: LinkStore
  @State private var draft: Capture?
  @State private var recording = false
  @State private var menu = false
  @State private var minutes = 15
  @State private var focused: UUID?
  var body: some View {
    VStack(spacing: 0) {
      if let latest = store.entries.first(where: { $0.id == focused }) {
        Button {
          focused = nil
        } label: {
          Text(latest.pending ? "В РАБОТЕ  ×" : "ЗАКРЫТЬ  ×")
            .font(.system(size: 10, weight: .semibold, design: .monospaced)).tracking(1.2)
            .foregroundStyle(.mint).padding(.horizontal, 9).padding(.vertical, 3)
            .background(.mint.opacity(0.18), in: Capsule())
        }.buttonStyle(.plain)
        ScrollView {
          Text(latest.result).font(.callout).multilineTextAlignment(.center)
          Buddy(face: store.face, busy: latest.pending).frame(height: 88)
        }
      } else {
        ZStack(alignment: .topTrailing) {
          Button {
            dictate("ask")
          } label: {
            Buddy(face: store.face, busy: false).frame(maxWidth: .infinity, maxHeight: .infinity)
              .contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityLabel("Дать поручение · " + store.face.name)
          Button {
            dictate("ask")
          } label: {
            Image(systemName: "mic.fill").frame(width: 42, height: 42).background(
              .blue.gradient, in: Circle())
          }.buttonStyle(.plain).accessibilityLabel("Диктовать")
        }
        HStack {
          Button {
            recording = true
          } label: {
            Image(systemName: "waveform").foregroundStyle(.yellow)
          }
          .accessibilityLabel("Записать голос")
          Button {
            menu = true
          } label: {
            Image(systemName: "ellipsis")
          }.accessibilityLabel("Ещё")
        }.controlSize(.small)
      }
    }
    .sheet(isPresented: $menu) {
      NavigationStack {
        List {
          Button("Заметка", systemImage: "note.text") {
            menu = false
            delayed("note")
          }
          Button("Напомнить", systemImage: "bell") {
            menu = false
            delayed("reminder")
          }
          NavigationLink("История") { History(store: store) }
        }.navigationTitle("GlassBot")
      }
    }
    .sheet(isPresented: $recording) { Recorder(store: store) }
    .sheet(item: $draft) { item in
      ScrollView {
        Text(item.text)
        if item.kind == "reminder" {
          Picker("Через", selection: $minutes) {
            ForEach(Set([1, 5, 10, 15, 30, 60, 120, 180, 1440, minutes]).sorted(), id: \.self) {
              Text("\($0) мин").tag($0)
            }
          }.frame(height: 75)
        }
        Button(item.kind == "ask" ? "Поручить" : item.kind == "note" ? "Сохранить" : "Напомнить") {
          draft = nil
          Task { await commit(item) }
        }.tint(.blue)
        Button("Отмена", role: .cancel) { draft = nil }
      }
    }
  }
  func delayed(_ kind: String) {
    Task {
      try? await Task.sleep(for: .milliseconds(450))
      dictate(kind)
    }
  }
  func dictate(_ kind: String) {
    guard let controller = WKApplication.shared().visibleInterfaceController else {
      store.problem = "Откройте приложение повторно"
      return
    }
    controller.presentTextInputController(withSuggestions: nil, allowedInputMode: .plain) { words in
      guard let text = (words?.first as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
        !text.isEmpty
      else { return }
      Task { @MainActor in
        guard text.utf16.count <= 4000 else {
          store.problem = "До 4000 символов"
          return
        }
        if kind == "ask",
          let note = try? #/(?i)^(?:запиши заметку|заметка)[ ,:]+(.+)$/#.wholeMatch(in: text)
        {
          draft = Capture(kind: "note", text: String(note.1))
        } else if kind == "ask",
          let match = try?
            #/(?i)^напомни(?: мне)? через (\d{1,4}) (минут\p{L}*|час\p{L}*)[ ,]+(.+)$/#.wholeMatch(
              in: text),
          let count = Int(match.1), count > 0
        {
          minutes = count * (match.2.lowercased().hasPrefix("час") ? 60 : 1)
          draft = Capture(kind: "reminder", text: String(match.3))
        } else {
          minutes = 15
          draft = Capture(kind: kind, text: text)
        }
      }
    }
  }
  func commit(_ item: Capture) async {
    var local = item
    if item.kind == "reminder" {
      let notifications = UNUserNotificationCenter.current()
      do {
        guard try await notifications.requestAuthorization(options: [.alert, .sound]) else {
          store.problem = "Разрешите уведомления на часах."
          return
        }
        let body = UNMutableNotificationContent()
        body.title = "GlassBot"
        body.body = item.text
        body.sound = .default
        let interval = Double(minutes) * 60
        try await notifications.add(
          UNNotificationRequest(
            identifier: item.id.uuidString, content: body,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)))
        local = Capture(
          id: item.id, kind: "reminder",
          text: Date().addingTimeInterval(interval).formatted() + " · " + item.text,
          result: "Напоминание на часах создано")
      } catch {
        store.problem = error.localizedDescription
        return
      }
    }
    store.add(local)
    focused = local.id
    WKInterfaceDevice.current().play(.success)
  }
}

struct Recorder: View {
  @ObservedObject var store: LinkStore
  @Environment(\.dismiss) var dismiss
  @State private var recorder: AVAudioRecorder?
  @State private var item = Capture(kind: "audio", text: "Голосовая заметка")
  @State private var paused = false
  @State private var elapsed = 0
  var body: some View {
    VStack {
      HStack {
        Image(systemName: "waveform").font(.title)
        Buddy(face: store.face, busy: !paused).frame(width: 54, height: 54)
      }
      HStack {
        Text(paused ? "ПАУЗА" : "LIVE").font(.caption2.bold()).padding(4).background(
          .orange, in: Capsule())
        Text(String(format: "%02d:%02d", elapsed / 60, elapsed % 60)).monospacedDigit()
      }
      HStack {
        Button {
          if paused {
            paused = !(recorder?.record() ?? false)
          } else {
            recorder?.pause()
            paused = true
          }
        } label: {
          Image(systemName: paused ? "play.fill" : "pause.fill")
        }
        Button {
          finish()
        } label: {
          Image(systemName: "checkmark")
        }
      }.tint(.orange).disabled(recorder == nil)
    }.foregroundStyle(.black).containerBackground(.yellow, for: .navigation)
      .background(Color.yellow.ignoresSafeArea())
      .task {
        do {
          guard await AVAudioApplication.requestRecordPermission() else {
            store.problem = "Разрешите доступ к микрофону."
            dismiss()
            return
          }
          let session = AVAudioSession.sharedInstance()
          try session.setCategory(.record)
          try session.setActive(true)
          let audio = try AVAudioRecorder(
            url: item.file,
            settings: [
              AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
              AVEncoderBitRateKey: 32000,
            ])
          guard !Task.isCancelled, audio.record() else { throw URLError(.cannotCreateFile) }
          recorder = audio
          while !Task.isCancelled && recorder != nil {
            elapsed = Int(audio.currentTime)
            if elapsed >= 300 || (!paused && !audio.isRecording) {
              finish()
              break
            }
            try? await Task.sleep(for: .milliseconds(250))
          }
        } catch {
          store.problem = error.localizedDescription
          dismiss()
        }
      }.onDisappear { finish() }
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
