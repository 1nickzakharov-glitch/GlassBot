import SwiftUI
import UserNotifications

@main struct Phone: App {
  @StateObject var link = LinkStore()
  @Environment(\.scenePhase) var phase
  var body: some Scene {
    WindowGroup {
      NavigationStack { Dashboard(link: link) }
        .preferredColorScheme(.dark)
        .task(id: phase) {
          while phase == .active && !Task.isCancelled {
            link.sync()
            try? await Task.sleep(for: .seconds(5))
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

private enum Panel: String, Identifiable {
  case settings, audio, reminder, note, ask
  var id: String { rawValue }
}
private struct Dashboard: View {
  @ObservedObject var link: LinkStore
  @State private var panel: Panel?
  @State private var text = ""
  @State private var when = Date()
  @State private var saved = 0
  @State private var submitting = false
  @FocusState var writing: Bool
  @Environment(\.accessibilityReduceMotion) var reduce
  var busy: Bool { link.entries.contains { $0.kind == "ask" && $0.state == "running" } }
  var heading: String {
    if busy { return "В работе" }
    if let last = link.entries.first {
      return ["audio": "Запись сохранена", "reminder": "Напоминание", "note": "Заметка сохранена"][
        last.kind] ?? (last.pending ? "Поручение" : "Ответ")
    }
    return link.face.name
  }
  var body: some View {
    VStack(spacing: 0) {
      Spacer(minLength: 12)
      VStack(spacing: 12) {
        Text(heading.uppercased()).font(.system(size: 12, weight: .semibold, design: .monospaced))
          .tracking(1.7)
          .padding(.vertical, 6).padding(.horizontal, 13).foregroundStyle(.mint).background(
            .mint.opacity(0.13), in: Capsule())
        if let last = link.entries.first {
          NavigationLink {
            History(store: link)
          } label: {
            VStack(spacing: 6) {
              Text(last.kind == "ask" ? last.result : last.text).lineLimit(3).font(
                .title3.weight(.medium))
              if last.due != nil { Text(last.statusText).foregroundStyle(.secondary) }
              if last.kind == "audio" { Text("Открыть запись").foregroundStyle(.secondary) }
            }
          }.buttonStyle(.plain)
        } else {
          Text("Что запомним?").font(.system(.largeTitle, design: .rounded, weight: .semibold))
            .minimumScaleFactor(0.7).lineLimit(1)
        }
      }.multilineTextAlignment(.center).padding(.horizontal, 24)
      Spacer(minLength: 16)
      Button {
        panel = link.pairing == nil ? .note : .ask
      } label: {
        Buddy(face: link.face, busy: busy).frame(maxWidth: 250, maxHeight: 250).contentShape(
          Circle())
      }.buttonStyle(.plain).accessibilityLabel(
        link.pairing == nil ? "Написать заметку" : "Поручить агенту")
      Spacer(minLength: 20)
      HStack(alignment: .top, spacing: 18) {
        action(.note, "Заметка", "note.text", .mint)
        action(.audio, "Запись", "waveform", .yellow)
        action(.reminder, "Напомнить", "bell.fill", .orange)
      }
      Button {
        panel = link.pairing == nil ? .settings : .ask
      } label: {
        Label(
          link.pairing == nil ? "Подключить Mac" : "Поручить агенту",
          systemImage: link.pairing == nil ? "macbook" : "bubble.fill"
        )
        .font(.headline).frame(maxWidth: .infinity, minHeight: 54).background(
          Color.blue.gradient, in: Capsule())
      }.buttonStyle(.plain).padding(.top, 28)
      Text(
        link.pairing == nil ? "Заметки и напоминания работают без Mac" : "Агент · " + link.face.name
      )
      .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(
        .vertical, 12)
    }.padding(.horizontal, 22).padding(.bottom, 10)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button {
            panel = .settings
          } label: {
            HStack(spacing: 7) {
              Circle().fill(link.macOnline ? Color.mint : .secondary).frame(width: 7, height: 7)
              Text(
                link.pairing == nil
                  ? "На устройстве" : link.macOnline ? "Mac на связи" : "Mac недоступен"
              ).font(.subheadline)
            }
          }.tint(.primary)
        }
        ToolbarItem(placement: .topBarTrailing) {
          NavigationLink {
            History(store: link)
          } label: {
            Image(systemName: "clock.arrow.circlepath")
          }.accessibilityLabel("История").tint(.primary)
        }
      }
      .animation(reduce ? nil : .smooth, value: link.entries.first?.id)
      .sensoryFeedback(.selection, trigger: panel)
      .sensoryFeedback(.success, trigger: saved)
      .sheet(item: $panel, onDismiss: { text = "" }) { mode in
        switch mode {
        case .settings: Connections(link: link).presentationDetents([.medium, .large])
        case .audio:
          Recorder(store: link).presentationDetents([.medium]).presentationDragIndicator(.visible)
        default: editor(mode)
        }
      }
  }
  func action(_ target: Panel, _ label: String, _ icon: String, _ color: Color) -> some View {
    Button {
      panel = target
    } label: {
      VStack(spacing: 10) {
        Image(systemName: icon).font(.title2).foregroundStyle(color).frame(width: 62, height: 62)
          .background(color.opacity(0.16), in: Circle())
        Text(label).font(.subheadline.weight(.medium)).lineLimit(1).minimumScaleFactor(0.75)
      }.frame(maxWidth: .infinity)
    }.buttonStyle(.plain)
  }
  func editor(_ mode: Panel) -> some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          TextField(
            mode == .ask ? "Что нужно сделать?" : "Напишите или продиктуйте…", text: $text,
            axis: .vertical
          )
          .lineLimit(3...12).font(.title3).focused($writing)
          if mode == .reminder { DatePicker("Напомнить", selection: $when, in: Date()...) }
          if mode == .ask && !link.macOnline {
            Text("Поручение будет отправлено, когда Mac появится в сети.").foregroundStyle(
              .secondary)
          }
        }.padding(22)
      }.navigationTitle(mode == .note ? "Заметка" : mode == .ask ? link.face.name : "Напоминание")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Отмена") { panel = nil } }
          ToolbarItem(placement: .confirmationAction) {
            Button(mode == .ask ? "Отправить" : "Сохранить") {
              submitting = true
              Task { await commit(mode) }
            }
            .disabled(
              submitting || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || (mode == .reminder && when <= Date()))
          }
        }.onAppear {
          when = Date().addingTimeInterval(900)
          writing = true
        }
    }.presentationDetents([.medium, .large])
  }
  func commit(_ mode: Panel) async {
    defer { submitting = false }
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard value.utf16.count <= 4000 else {
      panel = nil
      link.problem = "До 4000 символов"
      return
    }
    var item = Capture(kind: mode.rawValue, text: value)
    if mode == .reminder {
      do {
        let center = UNUserNotificationCenter.current()
        guard try await center.requestAuthorization(options: [.alert, .sound]) else {
          panel = nil
          link.problem = "Разрешите уведомления в настройках iPhone."
          return
        }
        let body = UNMutableNotificationContent()
        body.title = "GlassBot"
        body.body = value
        body.sound = .default
        item.due = when
        try await center.add(
          UNNotificationRequest(
            identifier: item.id.uuidString, content: body,
            trigger: UNTimeIntervalNotificationTrigger(
              timeInterval: max(1, when.timeIntervalSinceNow), repeats: false)))
      } catch {
        panel = nil
        link.problem = error.localizedDescription
        return
      }
    }
    if link.add(item) {
      text = ""
      saved += 1
    }
    panel = nil
  }
}
private struct Connections: View {
  @ObservedObject var link: LinkStore
  @Environment(\.dismiss) var dismiss
  @State private var code = ""
  @State private var checking = false
  @State private var error: String?
  var body: some View {
    NavigationStack {
      Form {
        Section {
          if let host = link.pairing?.host { Text("Mac · " + host) }
          SecureField("Строка из терминала GlassBot", text: $code).textInputAutocapitalization(
            .never
          ).autocorrectionDisabled()
        } footer: {
          Text(
            "Вставьте ключ с вашего Mac в той же сети Wi-Fi. При подключении на Mac отправятся все ожидающие поручения, заметки и аудиозаписи."
          )
        }
        if let error { Text(error).foregroundStyle(.orange) }
        Button(checking ? "Проверяю…" : "Подключить и синхронизировать") {
          guard let pair = Pairing(code) else { return }
          checking = true
          Task {
            defer { checking = false }
            do {
              _ = try await pair.post(Capture(kind: "profile", text: ""))
              guard pair.persist() else {
                error = "Не удалось сохранить ключ"
                return
              }
              link.pairing = pair
              link.sync(force: true)
              dismiss()
            } catch { self.error = "Проверьте ключ, сеть и запуск GlassBot на Mac." }
          }
        }.disabled(Pairing(code) == nil || checking)
      }.navigationTitle("Связь с Mac").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Закрыть") { dismiss() }.disabled(checking) }
    }.interactiveDismissDisabled(checking)
  }
}
