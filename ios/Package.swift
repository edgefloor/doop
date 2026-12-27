// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TondoCore",
    /* CryptoKit (AppleSignIn) needs 10.15 when the checks run on macOS */
    platforms: [.macOS(.v10_15), .iOS(.v16)],
    products: [.library(name: "TondoCore", targets: ["TondoCore"])],
    targets: [
        .target(name: "TondoCore", path: "Tondo/Core"),
        .executableTarget(name: "TondoCoreChecks", dependencies: ["TondoCore"], path: "Tests")
    ]
)
