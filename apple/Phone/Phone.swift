import SwiftUI
import UserNotifications

@main struct Phone: App {
  @StateObject var link = LinkStore()
  @Environment(\.scenePhase) var phase
  var body: some Scene {
    WindowGroup {
      Workspace(link: link)
        .preferredColorScheme(.light)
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
struct Workspace: View {
  @ObservedObject var link: LinkStore
  @State private var page = 1
  @State private var connect = false
  let pages = [
    ("agents", "Управление агентами", "person.2"), ("activity", "Активность", "waveform.path.ecg"),
    ("routines", "Расписания", "calendar"), ("skills", "Навыки", "sparkles"),
    ("connections", "Модели", "cpu"), ("settings", "Настройки", "gearshape"),
  ]
  var body: some View {
    TabView(selection: $page) {
      NavigationStack { Inbox(link: link) }.tabItem {
        Label("Чаты", systemImage: "bubble.left.and.bubble.right")
      }.tag(1)
      NavigationStack { Dashboard(link: link) }.tabItem {
        Label("Агент", systemImage: "face.smiling")
      }.tag(0)
      NavigationStack {
        List {
          Section {
            NavigationLink {
              History(store: link)
            } label: {
              Label("История записей", systemImage: "clock")
            }
            Button {
              connect = true
            } label: {
              Label("Mac и Apple Watch", systemImage: "applewatch")
            }.tint(.primary)
            NavigationLink {
              WatchGuide()
            } label: {
              Label("GlassBot на циферблате", systemImage: "applewatch.watchface")
            }
          } footer: {
            Text(link.watchState)
          }
          if link.fullAccess && link.macOnline {
            Section("GlassBot на Mac") {
              ForEach(pages, id: \.0) { page in
                NavigationLink {
                  PhoneWeb(link: link, section: page.0).toolbar(.hidden, for: .tabBar)
                    .navigationBarTitleDisplayMode(.inline)
                } label: {
                  Label(page.1, systemImage: page.2)
                }
              }
            }
          } else {
            Section {
              Button(link.pairing == nil ? "Подключить Mac" : "Проверить подключение") {
                if link.pairing == nil { connect = true } else { link.sync(force: true) }
              }
            } footer: {
              Text(
                "Управление агентами, моделями и расписаниями доступно с ключом полного доступа.")
            }
          }
          Section {
            Button("Включить диктовку RU") { link.enableDictation() }
            Text(link.dictationAvailability).font(.caption).foregroundStyle(.secondary)
            LabeledContent("Сборка iPhone", value: AppBuild.number)
          }
        }.navigationTitle("Ещё").onAppear { link.checkDictationAvailability() }
      }.tabItem { Label("Ещё", systemImage: "ellipsis") }.tag(2)
    }.sheet(isPresented: $connect) { Connections(link: link) }
      #if targetEnvironment(simulator) && DEBUG
        .onAppear { page = Int(ProcessInfo.processInfo.environment["GB_TAB"] ?? "1") ?? 1 }
      #endif
  }
}
private enum Panel: String, Identifiable {
  case settings, audio, reminder, note, ask
  var id: String { rawValue }
}
private struct QuickThread: Hashable {
  let agent: String
  let chat: String?
}
private struct Dashboard: View {
  @ObservedObject var link: LinkStore
  @State private var panel: Panel?
  @State private var text = ""
  @State private var when = Date()
  @State private var saved = 0
  @State private var submitting = false
  @State private var opening: QuickThread?
  @State private var afterDismiss: QuickThread?
  @FocusState var writing: Bool
  @Environment(\.accessibilityReduceMotion) var reduce
  var destinationTitle: String {
    if let chat = link.directory.chats.first(where: {
      $0.id == link.thread && $0.agent == link.current?.id
    }) { return chat.title }
    guard let person = link.current else { return "Выберите агента" }
    return "Основной чат · " + person.face.name
  }
  var busy: Bool {
    link.entries.contains {
      $0.kind == "ask" && $0.agent == link.current?.id && $0.state == "running"
    }
  }
  var heading: String {
    if busy { return "В работе" }
    if let last = link.entries.first(where: { $0.kind != "ask" || $0.agent == link.current?.id }) {
      return ["audio": "Запись сохранена", "reminder": "Напоминание", "note": "Заметка сохранена"][
        last.kind] ?? (last.pending ? "Поручение" : "Ответ")
    }
    return "GlassBot"
  }
  var body: some View {
    GeometryReader { frame in
      ScrollView {
        VStack(spacing: 0) {
          Spacer(minLength: 12)
          VStack(spacing: 12) {
            Text(heading.uppercased()).font(
              .system(size: 12, weight: .semibold, design: .monospaced)
            )
            .tracking(1.7)
            .padding(.vertical, 6).padding(.horizontal, 13).foregroundStyle(.mint).background(
              .mint.opacity(0.13), in: Capsule())
            if let last = link.entries.first(where: {
              $0.kind != "ask" || $0.agent == link.current?.id
            }
            ) {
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
              Text("Чем помочь?").font(.system(.largeTitle, design: .rounded, weight: .semibold))
                .minimumScaleFactor(0.7).lineLimit(1)
            }
          }.multilineTextAlignment(.center).padding(.horizontal, 24)
          Spacer(minLength: 16)
          TabView(selection: Binding(get: { link.current?.id ?? "" }, set: { link.choose($0) })) {
            ForEach(link.directory.agents) { p in
              VStack(spacing: 5) {
                Button {
                  panel = .ask
                } label: {
                  Buddy(face: p.face, busy: busy).frame(maxWidth: 164, maxHeight: 164).contentShape(
                    Circle())
                }.buttonStyle(.plain).accessibilityLabel("Поручить · " + p.face.name)
                Text(p.face.name).font(.title3.bold())
                Text(p.role).multilineTextAlignment(.center).font(.footnote).lineLimit(2)
                  .foregroundStyle(.secondary)
              }.padding(.bottom, 34).tag(p.id)
            }
          }.tabViewStyle(.page(indexDisplayMode: .automatic)).indexViewStyle(
            .page(backgroundDisplayMode: .always)
          ).frame(height: 272)
          Spacer(minLength: 20)
          HStack(alignment: .top, spacing: 18) {
            action(.note, "Заметка", "note.text", .teal)
            action(.audio, "Запись", "waveform", .indigo)
            action(.reminder, "Напомнить", "bell.fill", .orange)
          }
          Button {
            panel = .ask
          } label: {
            Label(
              "Поручить агенту",
              systemImage: "bubble.fill"
            )
            .font(.headline).frame(maxWidth: .infinity, minHeight: 54).background(
              GlassInk.color, in: Capsule()
            ).foregroundStyle(.white)
          }.buttonStyle(.plain).padding(.top, 28)
          if let person = link.current {
            Button {
              opening = QuickThread(agent: person.id, chat: link.thread)
            } label: {
              Label("Открыть · " + destinationTitle, systemImage: "bubble.left.and.bubble.right")
                .font(.footnote).multilineTextAlignment(.center)
            }.buttonStyle(.plain).foregroundStyle(.secondary).padding(.vertical, 12)
          }
        }.padding(.horizontal, 22).padding(.bottom, 10).frame(minHeight: frame.size.height)
      }.scrollBounceBehavior(.basedOnSize)
    }
    .navigationDestination(item: $opening) { target in
      if let person = link.directory.profile(target.agent) {
        ThreadScreen(
          link: link, person: person,
          chat: link.directory.chats.first { $0.id == target.chat && $0.agent == target.agent })
      }
    }
    .toolbar {
      ToolbarItem(placement: .topBarLeading) {
        Button {
          panel = .settings
        } label: {
          HStack(spacing: 7) {
            Circle().fill(link.macOnline ? Color.mint : .secondary).frame(width: 7, height: 7)
            Text(
              link.pairing == nil
                ? "Подключить Mac" : link.macOnline ? "Mac на связи" : "Mac недоступен"
            ).font(.subheadline)
          }
        }.tint(.primary)
      }

    }
    .animation(reduce ? nil : .smooth, value: link.entries.first?.id)
    .sensoryFeedback(.selection, trigger: panel)
    .sensoryFeedback(.success, trigger: saved)
    .sheet(item: $panel, onDismiss: {
      text = ""
      if let target = afterDismiss {
        afterDismiss = nil
        opening = target
      }
    }) { mode in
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
          if mode == .ask {
            Label("Диалог · " + destinationTitle, systemImage: "bubble.left.and.bubble.right")
              .font(.footnote).foregroundStyle(.secondary)
          }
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
    if mode == .ask {
      item.agent = link.current?.id
      item.session = link.thread
    }
    if link.add(item) {
      if mode == .ask, let agent = item.agent {
        afterDismiss = QuickThread(agent: agent, chat: item.session)
      }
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
          Label(link.watchState, systemImage: "applewatch")
          if let host = link.pairing?.host { Text("Mac · " + host) }
          SecureField("Ключ подключения с Mac", text: $code).textInputAutocapitalization(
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
      }.navigationTitle("Mac и Apple Watch").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Закрыть") { dismiss() }.disabled(checking) }
    }.interactiveDismissDisabled(checking)
  }
}

private struct WatchGuide: View {
  var body: some View {
    List {
      Section {
        Text(
          "Удерживайте циферблат на часах и выберите «Изменить». Для первой настройки подойдёт Modular («Модули»)."
        )
        Text(
          "Смахните влево до расширений. Коснитесь нужного места, прокрутите до GlassBot и выберите действие. Нажмите колёсико для сохранения."
        )
      } header: {
        Text("Как добавить")
      } footer: {
        Text(
          "В списке новых циферблатов GlassBot не появится. Его действия добавляются на существующий циферблат."
        )
      }
      Section("В центре") { Label("Сводка · напоминание и задачи", systemImage: "list.bullet") }
      Section("В круглых ячейках") {
        Label("Агент · открыть GlassBot", systemImage: "face.smiling")
        Label("Диктовать · дать поручение", systemImage: "mic.fill")
        Label("Диктофон · открыть запись", systemImage: "waveform")
        Label("Заметка · надиктовать текст", systemImage: "note.text")
      }
      Section("Чтобы агент оставался на экране") {
        Text(
          "На часах откройте Настройки → Основные → Возврат к циферблату → GlassBot. Выберите индивидуальную настройку и «Через 1 час»."
        )
        Text(
          "Дисплей всё равно гаснет. В разделе «Экран и яркость» выберите 70 секунд для пробуждения касанием."
        )
      }
    }.navigationTitle("Циферблат").navigationBarTitleDisplayMode(.inline)
  }
}
