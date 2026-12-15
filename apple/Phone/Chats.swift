import SwiftUI

struct Inbox: View {
  @ObservedObject var link: LinkStore
  @State private var search = ""
  @State private var newAgent: Profile?
  @State private var title = ""
  @State private var opening: Conversation?
  private func inbox(_ person: Profile) -> Conversation? {
    link.directory.chats.first { $0.inbox == true && $0.agent == person.id }
  }
  private var threads: [Conversation] { link.directory.chats.filter { $0.inbox != true } }
  var body: some View {
    List {
      Section("Агенты") {
        ForEach(
          link.directory.agents.filter {
            search.isEmpty || ($0.face.name + $0.role + (inbox($0)?.preview ?? "")).localizedCaseInsensitiveContains(search)
          }
        ) { p in
          NavigationLink {
            ThreadScreen(link: link, person: p, chat: nil)
          } label: {
            if let chat = inbox(p) {
              ChatRow(chat: chat, person: p)
            } else {
              AgentRow(person: p)
            }
          }
        }
      }
      Section("Отдельные чаты") {
        if threads.isEmpty && search.isEmpty {
          Text(
            link.pairing == nil
              ? "Выберите агента для локального диалога. Для ответов и общей истории подключите Mac."
              : link.historyAccess ? "Для отдельной темы нажмите кнопку нового чата вверху." : "Для создания чатов нужен доступ к истории."
          ).foregroundStyle(.secondary)
        }
        ForEach(
          threads.filter {
            search.isEmpty || ($0.title + $0.preview).localizedCaseInsensitiveContains(search)
          }
        ) { c in
          if let p = link.directory.profile(c.agent) {
            NavigationLink {
              ThreadScreen(link: link, person: p, chat: c)
            } label: {
              ChatRow(chat: c, person: p)
            }
          }
        }
      }
    }.listStyle(.plain).navigationTitle("Чаты").searchable(text: $search, prompt: "Агент или переписка")
      .toolbar {
        if link.historyAccess {
          Menu {
            ForEach(link.directory.agents) { p in Button(p.face.name) { newAgent = p } }
          } label: {
            Image(systemName: "square.and.pencil")
          }.accessibilityLabel("Новый чат")
        }
      }
      .refreshable { link.sync(force: true) }
      .alert(
        "Новый чат",
        isPresented: Binding(get: { newAgent != nil }, set: { if !$0 { newAgent = nil } }),
        presenting: newAgent
      ) { p in
        TextField("Название", text: $title)
        Button("Создать") {
          let name = title
          Task {
            do {
              guard let pair = link.pairing else { return }
              let dir = try await pair.workspace(["agent": p.id, "action": "new", "title": name])
              link.replace(dir)
              opening = dir.chats.first { $0.id == dir.selected }
              title = ""
            } catch { link.problem = "Новый чат недоступен. Проверьте доступ к истории на Mac." }
          }
        }.disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        Button("Отмена", role: .cancel) {}
      }
      .navigationDestination(
        isPresented: Binding(get: { opening != nil }, set: { if !$0 { opening = nil } })
      ) {
        if let c = opening, let person = link.directory.profile(c.agent) {
          ThreadScreen(link: link, person: person, chat: c)
        }
      }
  }
}
struct ThreadScreen: View {
  @ObservedObject var link: LinkStore
  let person: Profile
  let chat: Conversation?
  @State private var text = ""
  @State private var remote: Directory?
  @Environment(\.scenePhase) var phase
  var local: [Capture] {
    link.entries.reversed().filter {
      $0.kind == "ask" && $0.agent == person.id && $0.session == chat?.id
    }
  }
  var messages: Directory {
    var result = remote ?? Directory(agents: link.directory.agents)
    for item in local where remote == nil || item.pending || item.state == "error" {
      let id = item.id.uuidString
      if remote == nil || item.state == "waiting" {
        result.messages.append(Line(id: id, mine: true, agent: nil, state: "done", text: item.text))
      }
      if remote == nil || item.state != "running" {
        result.messages.append(
          Line(id: id + "r", mine: false, agent: person.id, state: item.state, text: item.result))
      }
    }
    return result
  }
  var body: some View {
    VStack(spacing: 0) {
      if remote == nil {
        Text(
          link.pairing == nil ? "Локальная очередь · для ответов нужен Mac" : "История устройства"
        ).font(.caption).foregroundStyle(.secondary).padding(.top, 6)
      }
      Transcript(data: messages, profile: person)
      Composer(text: $text, prompt: "Написать · " + person.face.name, waiting: false) {
        guard text.utf16.count <= 4000 else {
          link.problem = "До 4000 символов"
          return
        }
        if link.add(Capture(kind: "ask", text: text, agent: person.id, session: chat?.id)) {
          text = ""
        }
      }.padding(12)
    }.toolbar(.hidden, for: .tabBar).navigationTitle(chat?.title ?? person.face.name)
      .navigationBarTitleDisplayMode(.inline)
      .onAppear { link.choose(person.id, chat: chat?.id) }
      .task(id: phase) {
        while phase == .active && !Task.isCancelled, let pair = link.pairing {
          if !link.historyAccess {
            try? await Task.sleep(for: .seconds(3))
            continue
          }
          var fields = ["agent": person.id]
          fields["session"] = chat?.id
          do {
            let value = try await pair.workspace(fields)
            if !Task.isCancelled && link.pairing?.token == pair.token {
              remote = value
              link.replace(value)
            }
          } catch { remote = nil }
          try? await Task.sleep(for: .seconds(local.last?.pending == true ? 1.5 : 5))
        }
      }
  }
}
