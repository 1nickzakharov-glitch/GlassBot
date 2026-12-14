import SwiftUI
import WidgetKit

struct Moment: TimelineEntry { let date = Date() }
struct Provider: TimelineProvider {
  func placeholder(in context: Context) -> Moment { Moment() }
  func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) {
    completion(Moment())
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Moment>) -> Void) {
    completion(Timeline(entries: [Moment()], policy: .never))
  }
}
@main struct GlassFace: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "GlassBot", provider: Provider()) { _ in
      Image(systemName: "mic.fill")
        .font(.title3).widgetAccentable()
        .containerBackground(.black, for: .widget)
        .accessibilityLabel("Открыть GlassBot")
    }
    .configurationDisplayName("GlassBot")
    .description("Продиктуйте поручение агенту.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner])
  }
}
