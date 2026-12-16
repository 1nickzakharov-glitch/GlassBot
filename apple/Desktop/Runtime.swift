import Foundation

@MainActor final class DesktopRuntime {
  private let entry = Bundle.main.url(forResource: "daemon", withExtension: "mjs", subdirectory: "Runtime/dist")
  private var daemon: Process?
  private var ollama: Process?
  var installed: Bool { entry != nil }
  var environment = ProcessInfo.processInfo.environment
  var host: String? { environment["GLASSBOT_WATCH_IP"] }
  init() {
    guard installed else { return }
    environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    environment["GLASSBOT_WATCH_AGENT"] = "agent_assistant"
    environment["GLASSBOT_WATCH_AGENTS"] = "agent_researcher,agent_engineer,agent_writer"
    environment["GLASSBOT_NATIVE_PAIRING"] = "1"
    environment["OLLAMA_HOST"] = "127.0.0.1:11434"
    environment["OLLAMA_KEEP_ALIVE"] = "2m"
    environment["OLLAMA_NUM_PARALLEL"] = "1"
    environment["OLLAMA_MAX_LOADED_MODELS"] = "1"
    environment["GLASSBOT_WATCH_IP"] = Self.lanAddress()
  }
  private static func lanAddress() -> String? {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0 else { return nil }
    defer { freeifaddrs(first) }
    var cursor = first
    while let row = cursor?.pointee {
      cursor = row.ifa_next
      guard String(cString: row.ifa_name).hasPrefix("en"), let address = row.ifa_addr,
            address.pointee.sa_family == AF_INET else { continue }
      var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      guard getnameinfo(address, socklen_t(address.pointee.sa_len), &buffer, socklen_t(buffer.count),
                        nil, 0, NI_NUMERICHOST) == 0 else { continue }
      let ip = String(cString: buffer)
      let octets = ip.split(separator: ".").compactMap { Int($0) }
      if ip.hasPrefix("192.168.") || ip.hasPrefix("10.") ||
          (octets.count == 4 && octets[0] == 172 && (16...31).contains(octets[1])) { return ip }
    }
    return nil
  }
  private func run(_ program: String, _ arguments: [String]) throws -> Process {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/nice")
    p.arguments = ["-n", "10", program] + arguments
    p.environment = environment
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    try p.run()
    return p
  }
  func start() async throws {
    guard let entry, daemon?.isRunning != true else { return }
    let url = URL(string: "http://127.0.0.1:11434/api/version")!
    func available() async -> Bool {
      let response = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 1))
      return (response?.1 as? HTTPURLResponse)?.statusCode == 200
    }
    if !(await available()) && ollama?.isRunning != true {
      ollama = try? run("ollama", ["serve"])
      for _ in 0..<15 {
        if await available() { break }
        try await Task.sleep(for: .milliseconds(200))
      }
    }
    try Task.checkCancellation()
    daemon = try run("node", [entry.path, "--no-open", "--watch-local", "--desktop"])
  }
  func stop() {
    if daemon?.isRunning == true { daemon?.terminate() }
    if ollama?.isRunning == true { ollama?.terminate() }
  }
}
