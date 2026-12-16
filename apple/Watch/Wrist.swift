import AVFoundation
import SwiftUI
import UserNotifications
import WatchKit

@main struct Wrist: App {
  @StateObject var link = LinkStore()
  @Environment(\.scenePhase) var phase
  var body: some Scene {
    WindowGroup {
      Home(store: link)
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
  @State private var dictating = false
  @State private var menu = false
  @State private var choosing = false
  @State private var history = false
  @State private var route: String?
  @Environment(\.scenePhase) var phase
  @Environment(\.accessibilityReduceMotion) var reduce
  @State private var minutes = 15
  @State private var focused: UUID?
  var body: some View {
    VStack(spacing: 0) {
      if let latest = store.entries.first(where: { $0.id == focused }) {
        Button {
          focused = nil
        } label: {
          Text(
            latest.kind != "ask" && latest.kind != "dictation"
              ? "СОХРАНЕНО  ×" : latest.pending ? "В РАБОТЕ  ×" : "ЗАКРЫТЬ  ×"
          )
          .font(.system(size: 10, weight: .semibold, design: .monospaced)).tracking(1.2)
          .foregroundStyle(.mint).padding(.horizontal, 9).padding(.vertical, 3)
          .background(.mint.opacity(0.18), in: Capsule())
        }.buttonStyle(.plain)
        ScrollView {
          if latest.kind == "audio" {
            VStack(spacing: 8) {
              Image(systemName: "waveform").font(.title2).foregroundStyle(.yellow)
              Text(latest.state == "done" ? "Передано на Mac" : latest.onPhone == true
                ? "На iPhone" : "Сохранено на часах")
                .font(.callout.weight(.semibold))
              Button("Слушать", systemImage: "play.fill") { store.play(latest) }
                .disabled(!FileManager.default.fileExists(atPath: latest.file.path))
              Text("На iPhone: Ещё → История записей → Расшифровать")
                .font(.caption2).foregroundStyle(.secondary)
            }.multilineTextAlignment(.center)
          } else {
            Text(latest.kind == "ask" || latest.kind == "dictation" ? latest.result : latest.text).font(.callout)
              .multilineTextAlignment(.center)
            if latest.kind == "reminder" {
              Text(latest.statusText).font(.caption2).foregroundStyle(.mint)
            }
            Buddy(face: store.face, busy: (latest.kind == "ask" || latest.kind == "dictation") && latest.pending).frame(height: 88)
          }
        }
      } else {
        if let person = store.current {
          let pending = store.entries.filter {
            $0.pending && ($0.kind == "ask" || $0.kind == "dictation") && $0.agent == person.id
          }
          let next = store.entries.compactMap(\.due).filter { $0 > Date() }.min()
          let selected = store.directory.chats.first { $0.id == store.thread }
          WristPanel(
            person: person,
            caption: pending.first?.result ?? selected?.title ?? next.map {
              "Ближайшее · " + $0.formatted(date: .omitted, time: .shortened)
            } ?? "", busy: !pending.isEmpty, choose: { choosing = true },
            talk: { dictating = true }, record: { recording = true }, more: { menu = true },
            details: {
              if let first = pending.first {
                focused = first.id
              } else if selected != nil {
                choosing = true
              } else if let next {
                focused = store.entries.first { $0.due == next }?.id
              } else {
                dictating = true
              }
            }, count: pending.count, reminder: pending.isEmpty && selected == nil && next != nil
          )
          .ignoresSafeArea(.container, edges: .vertical)
          .animation(reduce ? nil : .smooth(duration: 0.25), value: person.id)
        }
      }
    }
    .sheet(isPresented: $choosing) {
      NavigationStack {
        List {
          Section("Агенты") {
            ForEach(store.directory.agents) { p in
              Button {
                store.choose(p.id)
                choosing = false
              } label: {
                HStack {
                  Buddy(face: p.face, busy: false).frame(width: 24, height: 24)
                  Text(p.face.name).lineLimit(1).minimumScaleFactor(0.65)
                }
              }
            }
          }
          Section("Чаты") {
            ForEach(store.directory.chats.filter { $0.inbox != true }) { c in
              if let person = store.directory.profile(c.agent) {
                Button {
                  store.choose(person.id, chat: c.id)
                  choosing = false
                } label: {
                  VStack(alignment: .leading) {
                    Text(c.title).lineLimit(2)
                    Text(c.detail).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
                  }
                }
              }
            }
          }
        }.navigationTitle("Кому")
      }
    }
    .sensoryFeedback(.selection, trigger: store.chosen)
    .animation(reduce ? nil : .smooth(duration: 0.32), value: focused)
    .sensoryFeedback(.success, trigger: store.entries.first(where: { $0.id == focused })?.state) {
      _, new in new == "done"
    }
    .simultaneousGesture(
      DragGesture(minimumDistance: 30).onEnded { value in
        guard focused == nil else { return }
        let dx = value.translation.width
        let dy = value.translation.height
        if abs(dy) > abs(dx) {
          if dy < -30 { menu = true }
          return
        }
        let agents = store.directory.agents
        guard abs(dx) > 36, agents.count > 1,
          let index = agents.firstIndex(where: { $0.id == store.current?.id })
        else { return }
        store.choose(agents[(index + (dx < 0 ? 1 : -1) + agents.count) % agents.count].id)
      }
    )
    .onOpenURL { url in
      guard url.scheme == "glassbot", !recording, !dictating, draft == nil else { return }
      focused = nil
      menu = false
      history = false
      choosing = false
      route = url.host
    }
    .task(id: "\(phase)-\(route ?? "")") {
      guard phase == .active, let action = route else { return }
      do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
      route = nil
      switch action {
      case "ask": dictating = true
      case "note": dictate(action)
      case "history": history = true
      case "audio": recording = true
      default: break
      }
    }
    .sheet(isPresented: $history) { NavigationStack { History(store: store) } }
    .sheet(isPresented: $menu) {
      NavigationStack {
        List {
          Button("Ввести текст", systemImage: "text.cursor") {
            menu = false
            delayed("ask")
          }
          Button("Заметка", systemImage: "note.text") {
            menu = false
            delayed("note")
          }
          Button("Напомнить", systemImage: "bell") {
            menu = false
            delayed("reminder")
          }
          NavigationLink("История") { History(store: store) }
          NavigationLink("Как говорить") {
            ScrollView {
              VStack(alignment: .leading, spacing: 8) {
                Label("Диктовка", systemImage: "mic.fill").foregroundStyle(.blue)
                Text("На iPhone откройте GlassBot → Ещё → Включить диктовку RU. На часах нажмите на агента или микрофон, говорите и нажмите «Отправить». Клавиатура не нужна.")
                Text("Для системного ввода и команд заметок и напоминаний откройте … → Ввести текст.")
                Label("Диктофон", systemImage: "record.circle").foregroundStyle(.yellow)
                Text("Сохраняет звук до 5 минут без расшифровки. Слушайте в «Истории». Запись передаётся на iPhone и подключённый Mac.")
              }.font(.footnote)
            }
          }
          Section {
            Text("Сборка \(AppBuild.number)").foregroundStyle(.secondary)
          }
        }.navigationTitle("GlassBot")
      }
    }
    .sheet(isPresented: $recording) {
      Recorder(store: store) { id in focused = id }
    }
    .sheet(isPresented: $dictating) {
      Recorder(store: store, dictation: true) { id in focused = id }
    }
    .sheet(item: $draft) { item in
      ScrollView {
        if item.kind == "ask" {
          Text(
            store.directory.chats.first(where: { $0.id == store.thread })?.title ?? store.face.name
          ).font(.caption2).foregroundStyle(.mint)
        }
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
    WKInterfaceDevice.current().play(.click)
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
          due: Date().addingTimeInterval(interval), result: "Напоминание на часах создано")
      } catch {
        store.problem = error.localizedDescription
        return
      }
    }
    guard store.add(local) else { return }
    focused = local.id
    WKInterfaceDevice.current().play(.success)
  }
}
