// swift-tools-version: 6.0
// The kitchen core under the Swift host, on the Mac: node test/native.ts apple builds the core and runs this.
import PackageDescription

let core = "\(Context.packageDirectory)/../.tscore"

let package = Package(
  name: "KitchenCheck",
  platforms: [.macOS(.v14)],
  dependencies: [.package(path: "../node_modules/tscore/hosts/swift")],
  targets: [
    .target(
      name: "Kitchen",
      dependencies: [.product(name: "TSCore", package: "swift")],
      swiftSettings: [.unsafeFlags(["-I", "\(core)/include/KitchenCoreC"])],
      linkerSettings: [.unsafeFlags(["\(core)/macos-dev/libkitchen.a", "-lc++"])]),
    .executableTarget(name: "Check", dependencies: ["Kitchen"], swiftSettings: [.unsafeFlags(["-I", "\(core)/include/KitchenCoreC"])]),
  ]
)
