import Foundation
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

extension Engine {
  /// Tells the core when the app goes to the background and comes back, and when the network goes and comes back.
  /// Kept values are saved on the way out, as the app may not come back.
  func watchSystem() {
    network.pathUpdateHandler = { [weak self] path in self?.tell(online: path.status == .satisfied) }
    network.start(queue: DispatchQueue(label: "tscore.network"))
    #if canImport(UIKit)
    let away = UIApplication.didEnterBackgroundNotification, back = UIApplication.willEnterForegroundNotification, quit = UIApplication.willTerminateNotification
    #elseif canImport(AppKit)
    let away = NSApplication.didHideNotification, back = NSApplication.didUnhideNotification, quit = NSApplication.willTerminateNotification
    #endif
    system = [away, back].map { notification in
      NotificationCenter.default.addObserver(forName: notification, object: nil, queue: nil) { [weak self] _ in
        if notification == away { self?.keeper.save() }
        self?.tell(active: notification == back)
      }
    }
    system.append(NotificationCenter.default.addObserver(forName: quit, object: nil, queue: nil) { [weak self] _ in self?.keeper.save() })
  }

  private func tell(active: Bool? = nil, online: Bool? = nil) {
    lock.withLock {
      self.active = active ?? self.active
      self.online = online ?? self.online
    }
    post(json(SystemMessage(id: -1, active: active, online: online)))
  }
}
