import SwiftUI
import WidgetKit

struct Moment: TimelineEntry {
  var date = Date()
  var brief = Brief()
}
struct Provider: TimelineProvider {
  var summary = false
  func placeholder(in context: Context) -> Moment {
    Moment(brief: Brief(dates: [Date().addingTimeInterval(1200)], tasks: 2))
  }
  func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : Moment(brief: Brief.read()))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Moment>) -> Void) {
    let brief = summary ? Brief.read() : Brief()
    let now = Date()
    let dates = [now] + brief.dates.filter { $0 > now }
    completion(Timeline(entries: dates.map { Moment(date: $0, brief: brief) }, policy: .never))
  }
}
struct Shortcut: Widget {
  let kind, title, icon: String
  init() { self.init(kind: "GlassBot", title: "Агент", icon: "bubble.left.fill") }
  init(kind: String, title: String, icon: String) {
    self.kind = kind
    self.title = title
    self.icon = icon
  }
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: Provider()) { _ in
      Group {
        if kind == "GlassBot" {
          ZStack {
            Circle().fill(Color(red: 0.325, green: 0.73, blue: 0.655))
            HStack(spacing: 2) {
              Capsule().frame(width: 3, height: 7)
              Capsule().frame(width: 4, height: 9)
            }.rotationEffect(.degrees(19)).offset(x: -3, y: -2).blendMode(.destinationOut)
          }.compositingGroup().widgetAccentable()
        } else {
          Image(systemName: icon).font(.title3).widgetAccentable()
        }
      }
      .containerBackground(.black, for: .widget)
      .widgetURL(URL(string: "glassbot://" + kind))
      .accessibilityLabel(title)
    }.configurationDisplayName(title).description("GlassBot").supportedFamilies([
      .accessoryCircular, .accessoryCorner,
    ])
  }
}
struct Summary: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "Brief", provider: Provider(summary: true)) { entry in
      VStack(alignment: .leading, spacing: 1) {
        Label("GlassBot", systemImage: "bubble.left.fill").font(.caption2.bold()).widgetAccentable()
        if let next = entry.brief.dates.first(where: { $0 > entry.date }) {
          HStack {
            Image(systemName: "bell.fill")
            Text(next, style: .time)
            if !Calendar.current.isDate(next, inSameDayAs: entry.date) {
              Text(next, format: .dateTime.day().month(.abbreviated))
            }
          }
        } else {
          Text("Нет напоминаний").lineLimit(1).minimumScaleFactor(0.75)
        }
        Text(entry.brief.tasks == 0 ? "Открыть историю" : "В работе · \(entry.brief.tasks)").font(
          .caption2)
      }.frame(maxWidth: .infinity, alignment: .leading).containerBackground(.black, for: .widget)
        .widgetURL(URL(string: "glassbot://history"))
    }.configurationDisplayName("Сводка").description("Ближайшее напоминание и поручения")
      .supportedFamilies([.accessoryRectangular])
  }
}
@main struct GlassFace: WidgetBundle {
  var body: some Widget {
    Shortcut(kind: "GlassBot", title: "Агент", icon: "bubble.left.fill")
    Shortcut(kind: "ask", title: "Диктовать", icon: "mic.fill")
    Shortcut(kind: "audio", title: "Диктофон", icon: "waveform")
    Shortcut(kind: "note", title: "Заметка", icon: "note.text")
    Summary()
  }
}
