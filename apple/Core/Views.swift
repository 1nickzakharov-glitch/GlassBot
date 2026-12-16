import SwiftUI

enum AppBuild {
  static var number: String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—"
  }
}
enum GlassInk {
  static let color = Color(red: 17.0 / 255, green: 17.0 / 255, blue: 15.0 / 255)
}

#if !os(watchOS)
  struct AgentRow: View {
    let person: Profile
    var chosen = false
    var body: some View {
      HStack(spacing: 12) {
        Buddy(face: person.face, busy: false, animated: false).frame(width: 40, height: 40)
        VStack(alignment: .leading, spacing: 3) {
          Text(person.face.name).font(.headline).lineLimit(1)
          Text(person.role).foregroundStyle(.secondary).font(.subheadline).lineLimit(1)
        }
        Spacer(minLength: 0)
        if chosen { Image(systemName: "checkmark.circle.fill").foregroundStyle(.mint) }
      }.contentShape(Rectangle())
    }
  }
  struct ChatRow: View {
    let chat: Conversation
    let person: Profile?
    var body: some View {
      HStack(spacing: 12) {
        if let person {
          Buddy(face: person.face, busy: chat.active, animated: chat.active).frame(
            width: 36, height: 36)
        } else {
          Image(systemName: "person.2.fill").frame(width: 36)
        }
        VStack(alignment: .leading, spacing: 4) {
          HStack {
            Text(chat.title).font(.headline).lineLimit(1)
            Spacer()
            if chat.active { Circle().fill(.mint).frame(width: 7, height: 7) }
          }
          Text(chat.detail).font(.subheadline).foregroundStyle(
            chat.active ? Color.mint : .secondary
          ).lineLimit(1)
        }
      }.contentShape(Rectangle())
    }
  }
  struct Transcript: View {
    let data: Directory
    let profile: Profile?
    var body: some View {
      ScrollViewReader { reader in
        ScrollView {
          LazyVStack(spacing: 20) {
            if data.messages.isEmpty, let profile {
              Buddy(face: profile.face, busy: false).frame(width: 122, height: 122).padding(
                .top, 54)
              Text(profile.face.name).font(.title2.bold())
              Text(profile.role).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            ForEach(data.messages) { line in
              HStack(alignment: .top, spacing: 10) {
                if line.mine {
                  Spacer(minLength: 28)
                } else if let author = data.profile(line.agent) ?? profile {
                  Buddy(
                    face: author.face, busy: line.state == "streaming",
                    animated: line.state == "streaming"
                  ).frame(
                    width: 30, height: 30)
                }
                VStack(alignment: .leading, spacing: 6) {
                  if !line.mine {
                    Text(data.profile(line.agent)?.face.name ?? "GlassBot").font(
                      .subheadline.bold()
                    ).foregroundStyle(.secondary)
                  }
                  Text(line.text).foregroundStyle(line.mine ? Color.white : Color.primary).font(
                    .system(size: 16)
                  ).lineSpacing(3).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                  if line.state == "error" {
                    Label("Ошибка ответа", systemImage: "exclamationmark.circle").font(.caption)
                      .foregroundStyle(.orange)
                  }
                }.padding(.horizontal, line.mine ? 16 : 0).padding(.vertical, line.mine ? 11 : 0)
                  .background(
                    line.mine ? GlassInk.color : .clear,
                    in: RoundedRectangle(cornerRadius: 20))
                if !line.mine { Spacer(minLength: 0) }
              }.id(line.id)
            }
          }.padding(20).frame(maxWidth: 760).frame(maxWidth: .infinity)
        }.onChange(of: data.messages.last?.id, initial: true) { _, id in
          if let id { reader.scrollTo(id, anchor: .bottom) }
        }
      }
    }
  }
  struct Composer: View {
    @Binding var text: String
    var prompt: String
    var waiting: Bool
    var send: () -> Void
    var body: some View {
      HStack(alignment: .bottom, spacing: 12) {
        TextField(prompt, text: $text, axis: .vertical).textFieldStyle(.plain).font(.body)
          .lineLimit(1...6).padding(.vertical, 9)
        Button(action: send) {
          Image(systemName: "arrow.up.circle.fill").font(.system(size: 34)).foregroundStyle(.blue)
        }
        .buttonStyle(.plain).keyboardShortcut(.return, modifiers: .command)
        .accessibilityLabel("Отправить").disabled(
          waiting || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }.padding(.leading, 18).padding(.trailing, 10).padding(.vertical, 9).background(
        Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 25)
      ).overlay(RoundedRectangle(cornerRadius: 25).stroke(Color.primary.opacity(0.1)))
    }
  }

#endif
struct WristPanel: View {
  let person: Profile
  let caption: String
  let busy: Bool
  var choose: () -> Void
  var talk: () -> Void
  var record: () -> Void
  var more: () -> Void
  var details: () -> Void
  var count: Int
  var reminder: Bool
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 0) {
        Button(action: choose) {
          HStack(spacing: 3) {
            Text(person.face.name).lineLimit(1).allowsTightening(true).minimumScaleFactor(0.71)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
          }.font(.system(size: 13, weight: .semibold, design: .rounded))
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
            .contentShape(Rectangle())
        }.accessibilityHint("Выбрать агента или чат")
        // Reserve the trailing corner for the system clock, including 24-hour time.
        Color.clear.frame(width: 52, height: 1).allowsHitTesting(false)
      }.padding(.leading, 12).padding(.top, 2)
      Button(action: talk) {
        ZStack {
          Buddy(face: person.face, busy: busy)
            .id(person.id)
            .transition(.opacity.combined(with: .scale(scale: 0.9)))
        }.frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
      }.accessibilityLabel("Диктовать · " + person.face.name)
      if !caption.isEmpty {
        Button(action: details) {
          HStack(spacing: 4) {
            if busy {
              Image(systemName: "waveform").font(.system(size: 11, weight: .medium))
                .foregroundStyle(
                  .mint)
            } else {
              Image(systemName: reminder ? "bell.fill" : "bubble.left.fill").font(.system(size: 9))
                .foregroundStyle(reminder ? Color.orange : .secondary)
            }
            Text(caption).font(.system(size: 11, weight: .medium)).lineLimit(1).minimumScaleFactor(
              0.75)
            if count > 1 {
              Text(String(count)).font(.system(size: 10, weight: .bold)).padding(.horizontal, 4)
                .background(.mint.opacity(0.18), in: Capsule())
            }
          }.foregroundStyle(busy ? Color.mint : .secondary).frame(
            maxWidth: .infinity, minHeight: 19
          )
          .contentShape(Rectangle())
        }
      }
      HStack(spacing: 4) {
        key("record.circle", "Сохранить аудиозапись без расшифровки", .yellow, record)
        key("mic.fill", "Продиктовать текст агенту", .white, talk)
        key("ellipsis", "Меню", .white, more)
      }.frame(maxWidth: .infinity, alignment: .bottom)
    }.frame(maxHeight: .infinity, alignment: .bottom).buttonStyle(.plain)
  }
  func key(_ icon: String, _ label: String, _ color: Color, _ action: @escaping () -> Void)
    -> some View
  {
    Button(action: action) {
      Image(systemName: icon).font(.system(size: icon == "mic.fill" ? 18 : 16, weight: .semibold))
        .foregroundStyle(color)
        .frame(width: icon == "mic.fill" ? 50 : 39, height: 39)
        .background(
          icon == "mic.fill" ? Color.blue : .white.opacity(0.13), in: Capsule()
        )
        .contentShape(Capsule())
    }.accessibilityLabel(label)
  }
}
