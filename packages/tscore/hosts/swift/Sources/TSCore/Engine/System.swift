import Foundation
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

extension Engine {
  /// Tells the core what the device is, when the app goes to the background and comes back, when the network goes and
  /// comes back, and when the person changes the locale or the time zone. Kept values are saved on the way out, as the
  /// app may not come back.
  func watchSystem() {
    post(json(Engine.news()))
    network.pathUpdateHandler = { [weak self] path in self?.tell(online: path.status == .satisfied) }
    network.start(queue: DispatchQueue(label: "tscore.network"))
    #if canImport(UIKit)
    // A launch into the background, for a background task or a push, never posts didEnterBackground.
    let launched: @MainActor @Sendable () -> Void = { [weak self] in
      if UIApplication.shared.applicationState == .background { self?.tell(active: false) }
    }
    if Thread.isMainThread { MainActor.assumeIsolated(launched) } else { DispatchQueue.main.async { MainActor.assumeIsolated(launched) } }
    let away = UIApplication.didEnterBackgroundNotification, back = UIApplication.willEnterForegroundNotification, quit = UIApplication.willTerminateNotification
    system = [away, back].map { notification in
      NotificationCenter.default.addObserver(forName: notification, object: nil, queue: nil) { [weak self] _ in
        if notification == away { self?.keeper.save() }
        self?.tell(active: notification == back)
      }
    }
    #elseif canImport(AppKit)
    // In front while one of its windows shows: not hidden, minimized or on another Space.
    let quit = NSApplication.willTerminateNotification
    system = [NotificationCenter.default.addObserver(forName: NSApplication.didChangeOcclusionStateNotification, object: nil, queue: .main) { [weak self] _ in
      let showing = MainActor.assumeIsolated { NSApp.occlusionState.contains(.visible) }
      if !showing { self?.keeper.save() }
      self?.tell(active: showing)
    }]
    #endif
    system.append(NotificationCenter.default.addObserver(forName: quit, object: nil, queue: nil) { [weak self] _ in self?.keeper.save() })
    system += [NSLocale.currentLocaleDidChangeNotification, .NSSystemTimeZoneDidChange].map { notification in
      NotificationCenter.default.addObserver(forName: notification, object: nil, queue: nil) { [weak self] _ in
        NSTimeZone.resetSystemTimeZone()
        self?.post(json(SystemMessage(locale: Engine.locale, timeZone: Engine.timeZone)))
      }
    }
  }

  /// Everything the device says, for a core that's starting.
  static func news(active: Bool? = nil, online: Bool? = nil) -> SystemMessage {
    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    return SystemMessage(active: active, online: online, platform: platform, appVersion: version ?? "", locale: locale, timeZone: timeZone)
  }

  /// The autoupdating locale gives its identifier as it is, not as BCP 47, so a fixed copy converts it.
  private static var locale: String { Locale(identifier: Locale.autoupdatingCurrent.identifier).identifier(.bcp47) }
  private static var timeZone: String { TimeZone.current.identifier }

  private static var platform: String {
    #if os(visionOS)
    "visionos"
    #elseif os(macOS) || targetEnvironment(macCatalyst)
    "macos"
    #elseif targetEnvironment(simulator)
    ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER", default: ""].hasPrefix("iPad") ? "ipados" : "ios"
    #else
    machine.hasPrefix("iPad") ? "ipados" : "ios"
    #endif
  }

  #if os(iOS) && !targetEnvironment(simulator)
  private static var machine: String {
    var system = utsname()
    uname(&system)
    return withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
  }
  #endif

  private func tell(active: Bool? = nil, online: Bool? = nil) {
    lock.withLock {
      self.active = active ?? self.active
      self.online = online ?? self.online
    }
    post(json(SystemMessage(active: active, online: online)))
  }
}
