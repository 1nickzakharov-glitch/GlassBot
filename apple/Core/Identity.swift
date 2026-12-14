import SwiftUI

struct AgentFace: Codable, Equatable {
  struct Eye: Codable, Equatable {
    let x, y, width, height, angle: Double
  }
  let name, shape, color: String
  let eyes: [Eye]
  static let starter = AgentFace(
    name: "Ассистент", shape: "circle", color: "#53baa7",
    eyes: [
      Eye(x: 19.3, y: 20.65, width: 4.7, height: 9.4, angle: 18),
      Eye(x: 12.2, y: 19.1, width: 3.6, height: 7.7, angle: 23),
    ])
  static func cached() -> AgentFace {
    guard let data = UserDefaults.standard.data(forKey: "agentFace"),
      let face = try? JSONDecoder().decode(Self.self, from: data)
    else { return .starter }
    return face
  }
}

struct Buddy: View {
  @Environment(\.accessibilityReduceMotion) var reduce
  @State private var lift = false
  @State private var blink = false
  @State private var look = false
  @Environment(\.scenePhase) var phase
  let face: AgentFace
  var busy: Bool
  var animated = true
  var body: some View {
    let rgb = UInt64(face.color.dropFirst(), radix: 16) ?? 0x53baa7
    let tint = Color(
      red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
      blue: Double(rgb & 255) / 255)
    GeometryReader { proxy in
      let unit = min(proxy.size.width, proxy.size.height) / 48
      ZStack(alignment: .topLeading) {
        Image("Agent-" + face.shape).resizable().renderingMode(.template)
          .foregroundStyle(tint)
          .overlay(
            LinearGradient(
              colors: [.white.opacity(0.1), .clear], startPoint: .top, endPoint: .center
            )
            .mask(Image("Agent-" + face.shape).resizable()))
        ForEach(face.eyes.indices, id: \.self) { index in
          let eye = face.eyes[index]
          Capsule().fill(.white).frame(width: unit * eye.width, height: unit * eye.height)
            .scaleEffect(x: 1, y: blink ? 0.12 : 1)
            .rotationEffect(.degrees(eye.angle))
            .offset(x: look ? (eye.angle > 0 ? 4 : -4) * unit : 0)
            .position(x: unit * eye.x, y: unit * eye.y)
        }
      }.frame(width: 48 * unit, height: 48 * unit)
    }.aspectRatio(1, contentMode: .fit)
      .rotationEffect(.degrees(reduce ? 0 : (lift ? 1.5 : -1.5)), anchor: .bottom)
      .offset(y: !reduce && lift ? -3 : 0)
      .animation(
        reduce ? nil : .easeInOut(duration: busy ? 0.55 : 1.9).repeatForever(), value: lift
      )
      .task(id: "\(phase)-\(busy)-\(reduce)") {
        lift = false
        blink = false
        look = false
        guard animated, !reduce, phase == .active else { return }
        await Task.yield()
        lift = true
        do {
          while !Task.isCancelled {
            try await Task.sleep(for: .milliseconds(busy ? 1250 : 3400))
            withAnimation(.easeOut(duration: 0.09)) { blink = true }
            try await Task.sleep(for: .milliseconds(110))
            withAnimation(.spring(duration: 0.32, bounce: 0.18)) {
              blink = false
              look.toggle()
            }
          }
        } catch {
          blink = false
          look = false
        }
      }
      .accessibilityHidden(true)
  }
}
