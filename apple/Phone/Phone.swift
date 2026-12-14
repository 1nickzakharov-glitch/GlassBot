import SwiftUI

@main struct Phone: App {
  @StateObject var link = LinkStore()
  @Environment(\.scenePhase) var phase
  @State private var code = ""
  @State private var text = ""
  @State private var showPairing = false
  @FocusState var typing: Bool
  var body: some Scene {
    WindowGroup {
      NavigationStack {
        VStack(spacing: 14) {
          Spacer()
          Buddy(busy: link.entries.first?.pending == true)
            .frame(maxHeight: typing ? 90 : 260)
            .mask(
              LinearGradient(
                colors: [.white, .white, .white, .clear], startPoint: .top, endPoint: .bottom))
          if let last = link.entries.first {
            NavigationLink {
              History(store: link)
            } label: {
              VStack(spacing: 8) {
                Label(last.text, systemImage: last.icon).font(.subheadline).foregroundStyle(
                  .secondary
                ).lineLimit(1)
                Text(last.result).font(.title3).lineLimit(4).multilineTextAlignment(.center)
              }
            }.buttonStyle(.plain)
          } else {
            Text("Я слушаю").font(.title.bold())
            Text("Продиктуйте задачу на часах или напишите здесь.").multilineTextAlignment(.center)
              .foregroundStyle(.secondary)
          }
          Spacer()
          if link.pairing == nil {
            Button("Связать с Mac", systemImage: "macbook") { showPairing = true }.buttonStyle(
              .borderedProminent)
            Text("До подключения записи останутся на устройствах.").font(.footnote).foregroundStyle(
              .secondary)
          }
          HStack {
            TextField("Сообщение агенту", text: $text, axis: .vertical).lineLimit(1...5).focused(
              $typing)
            Button {
              send("note")
            } label: {
              Image(systemName: "note.text.badge.plus")
            }.accessibilityLabel("Сохранить заметку")
            Button {
              send("ask")
            } label: {
              Image(systemName: "arrow.up.circle.fill").font(.largeTitle)
            }.accessibilityLabel("Поручить")
          }.padding().background(.thinMaterial, in: RoundedRectangle(cornerRadius: 28))
        }.padding().navigationTitle("GlassBot").navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .topBarLeading) {
              Button("Подключение", systemImage: "macbook") { showPairing = true }
            }
            ToolbarItem(placement: .topBarTrailing) {
              NavigationLink {
                History(store: link)
              } label: {
                Image(systemName: "clock.arrow.circlepath")
              }.accessibilityLabel("История")
            }
          }
          .sheet(isPresented: $showPairing) {
            NavigationStack {
              Form {
                Section {
                  if let host = link.pairing?.host { Text("Mac · " + host) }
                  SecureField("IP | отпечаток | ключ", text: $code).textInputAutocapitalization(
                    .never
                  ).autocorrectionDisabled()
                } footer: {
                  Text(
                    "Вставьте секретную строку из терминала GlassBot. Все ожидающие записи и поручения будут отправлены на этот Mac."
                  )
                }
                Button("Сохранить и синхронизировать") {
                  if let pair = Pairing(code), pair.persist() {
                    link.pairing = pair
                    link.sync(force: true)
                    showPairing = false
                  } else {
                    link.problem = "Не удалось сохранить ключ"
                    showPairing = false
                  }
                }.disabled(Pairing(code) == nil)
              }.navigationTitle("Связь с Mac")
            }.onDisappear { code = "" }
          }
          .alert(
            "GlassBot",
            isPresented: Binding(get: { link.problem != nil }, set: { _ in link.problem = nil })
          ) {
            Button("ОК") {}
          } message: {
            Text(link.problem ?? "")
          }
      }.preferredColorScheme(.dark)
        .task(id: phase) {
          while phase == .active && !Task.isCancelled {
            link.sync()
            try? await Task.sleep(for: .seconds(4))
          }
        }
    }
  }
  func send(_ kind: String) {
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty else { return }
    guard value.utf16.count <= 4000 else {
      link.problem = "До 4000 символов"
      return
    }
    link.add(Capture(kind: kind, text: value))
    text = ""
    typing = false
  }
}
