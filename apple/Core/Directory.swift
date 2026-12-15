import Foundation

struct Profile: Codable, Identifiable, Equatable {
  let id, role: String
  let face: AgentFace
}
struct Conversation: Codable, Identifiable, Equatable {
  let id: String
  let agent: String?
  let title, preview: String
  let updated: Double
  let status: String
  var inbox: Bool?
  var active: Bool { status == "running" || status == "awaiting" }
  var detail: String {
    status == "awaiting"
      ? "Ждёт решения на Mac"
      : active ? "Агент работает…" : preview.isEmpty ? "Нет сообщений" : preview
  }
}
struct Line: Codable, Identifiable, Equatable {
  let id: String
  let mine: Bool
  let agent: String?
  let state, text: String
}
struct Directory: Codable, Equatable {
  var agents: [Profile]
  var chats: [Conversation] = []
  var selected: String?
  var messages: [Line] = []
  func profile(_ id: String?) -> Profile? { agents.first { $0.id == id } }
  var compact: Self {
    Self(
      agents: Array(agents.prefix(16)),
      chats: chats.prefix(10).map {
        Conversation(
          id: $0.id, agent: $0.agent, title: String($0.title.prefix(35)),
          preview: String($0.preview.prefix(54)), updated: $0.updated, status: $0.status, inbox: $0.inbox)
      })
  }
  static let starters = Directory(agents: [
    Profile(
      id: "agent_assistant", role: "Ответы на всё: идеи, объяснения, разбор задач",
      face: AgentFace(
        name: "Ассистент", shape: "circle", color: "#53baa7",
        eyes: [
          AgentFace.Eye(x: 19.3, y: 20.65, width: 4.7, height: 9.4, angle: 18),
          AgentFace.Eye(x: 12.2, y: 19.1, width: 3.6, height: 7.7, angle: 23),
        ])),
    Profile(
      id: "agent_researcher", role: "Поиск в интернете, источники, проверка фактов",
      face: AgentFace(
        name: "Исследователь", shape: "triangle", color: "#3c81f6",
        eyes: [
          AgentFace.Eye(x: 26.3, y: 26.65, width: 4.7, height: 9.4, angle: -18),
          AgentFace.Eye(x: 33.4, y: 25.1, width: 3.6, height: 7.7, angle: -23),
        ])),
    Profile(
      id: "agent_engineer", role: "Код, серверы, автоматизация, работа с файлами",
      face: AgentFace(
        name: "Инженер", shape: "triangle", color: "#f0a13a",
        eyes: [
          AgentFace.Eye(x: 21.7, y: 34.65, width: 4.7, height: 9.4, angle: 18),
          AgentFace.Eye(x: 14.600000000000001, y: 33.1, width: 3.6, height: 7.7, angle: 23),
        ])),
    Profile(
      id: "agent_writer", role: "Тексты, посты, письма и релиз-ноты в вашем тоне",
      face: AgentFace(
        name: "Писатель", shape: "circle", color: "#895cf5",
        eyes: [
          AgentFace.Eye(x: 19.3, y: 27.65, width: 4.7, height: 9.4, angle: 18),
          AgentFace.Eye(x: 12.2, y: 26.1, width: 3.6, height: 7.7, angle: 23),
        ])),
  ])
}
