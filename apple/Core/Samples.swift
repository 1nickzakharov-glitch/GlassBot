#if DEBUG
  import Foundation
  extension Directory {
    static let sample: Directory = {
      let a = starters.agents
      let summaries = [
        ("План на сегодня", "До встречи осталось 40 минут", 0),
        ("Обзор голосовых помощников", "Сравнил три варианта для часов", 1),
        ("Прототип для Apple Watch", "Сборка готова к проверке", 2),
        ("Заметки со встречи", "Черновик письма готов", 3),
      ]
      let chats = summaries.enumerated().map { i, v in
        Conversation(
          id: String(i), agent: a[v.2].id, title: v.0, preview: v.1, updated: 0, status: "idle")
      }
      let messages = [
        "Что осталось на сегодня?",
        "В 14:00 — созвон с командой. До него стоит проверить сборку для часов и отправить макет.",
        "Собери короткий план проверки для часов.",
        "Начните с диктовки. Попросите агента записать мысль и проверьте, что она появилась в истории на телефоне.\n\nЗатем отключите Wi-Fi, создайте напоминание и проверьте, что часы сработали без Mac.",
        "А когда созвон?", "В 14:00. До встречи осталось 40 минут.",
      ].enumerated().map { i, value in
        Line(id: String(i), mine: i % 2 == 0, agent: a[0].id, state: "done", text: value)
      }
      return Directory(agents: a, chats: chats, selected: "0", messages: messages)
    }()
  }
#endif
