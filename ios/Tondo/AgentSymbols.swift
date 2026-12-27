import SwiftUI

/// A planet for the Agents tab. A gap between the near edge of the
/// ring and the planet keeps the silhouette readable at toolbar size.
struct AgentsSymbol: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 22
        let transform = CGAffineTransform(translationX: rect.midX, y: rect.midY)
            .scaledBy(x: scale, y: scale).rotated(by: -0.5)
        var path = Path()
        path.move(to: CGPoint(x: -7.9, y: 0))
        path.addArc(center: .zero, radius: 7.9, startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
        path.addQuadCurve(to: CGPoint(x: -7.9, y: 0), control: CGPoint(x: 0, y: 2.8))
        path.closeSubpath()
        path.move(to: CGPoint(x: -7.4, y: 2.75))
        path.addQuadCurve(to: CGPoint(x: 7.4, y: 2.75), control: CGPoint(x: 0, y: 4.65))
        path.addCurve(to: CGPoint(x: -7.4, y: 2.75), control1: CGPoint(x: 4.8, y: 9.85), control2: CGPoint(x: -4.8, y: 9.85))
        path.closeSubpath()
        path.move(to: CGPoint(x: -8.45, y: -3.25))
        path.addCurve(to: CGPoint(x: 8.45, y: -3.25), control1: CGPoint(x: -24, y: 5.2), control2: CGPoint(x: 24, y: 5.2))
        path.addCurve(to: CGPoint(x: -8.45, y: -3.25), control1: CGPoint(x: 17, y: 2.2), control2: CGPoint(x: -17, y: 2.2))
        path.closeSubpath()
        return path.applying(transform)
    }
}

/// The same ribbon projection as the course (src/components/OrbitMark.tsx).
/// Keep the timeline local to the art and stop it whenever the prompt is active.
struct OrbitArtwork: View {
    let paused: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var start = Date()

    private static let circle = (0..<108).map { index in
        let a = Double(index) * 2 * .pi / 108
        return (a: a, x: cos(a), y: sin(a))
    }

    var body: some View {
        let still = paused || reduceMotion || phase != .active || ProcessInfo.processInfo.isLowPowerModeEnabled
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: still)) { timeline in
            let time = 5.98 + (still ? 0 : timeline.date.timeIntervalSince(start) * 0.53)
            Canvas(rendersAsynchronously: true) { context, size in
                let scale = min(size.width, size.height) / 326
                context.translateBy(x: size.width / 2, y: size.height / 2)
                context.scaleBy(x: scale, y: scale)
                context.rotate(by: .radians(-0.67 + 0.12 * sin(time)))
                let dark = scheme == .dark
                context.blendMode = dark ? .plusLighter : .multiply
                for index in 0..<54 {
                    let q = Double(index) * 2 * .pi / 54
                    var path = Path()
                    for point in Self.circle {
                        let a = point.a
                        let twist = 2 * a + q + time * 1.6
                        let radius = 111 + 34 * cos(twist) + 8 * sin(3 * a + time)
                        let z = 42 * sin(twist) + 41 * cos(2 * a + 0.5 * time)
                        let p = CGPoint(x: radius * point.x, y: radius * point.y * 0.78 - z * 0.63)
                        if a == 0 { path.move(to: p) } else { path.addLine(to: p) }
                    }
                    path.closeSubpath()
                    let color = Color(hue: (257 + 34 * sin(q + time)) / 360,
                                      saturation: dark ? 0.56 : 0.78, brightness: dark ? 1 : 0.94)
                    context.stroke(path, with: .color(color.opacity(0.43 + 0.18 * cos(3 * q - time))), lineWidth: 2.5)
                }
            }
        }
    }
}

/// At toolbar size, use three overlapping loops from the ribbon instead of
/// a solid silhouette. The open centre remains visible in either appearance.
struct OrbitSymbol: View {
    var body: some View {
        Canvas { context, size in
            let scale = min(size.width, size.height) / 22
            context.translateBy(x: size.width / 2, y: size.height / 2)
            context.scaleBy(x: scale, y: scale)
            context.rotate(by: .degrees(-37))
            let loop = Path(ellipseIn: CGRect(x: -9.8, y: -5.3, width: 19.6, height: 10.6))
            for offset in [-3.6, 0, 3.6] {
                context.stroke(loop.offsetBy(dx: 0, dy: offset), with: .foreground, lineWidth: 1.65)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

/// Orbit and specialists have distinct marks. External providers use their cursor paths.
struct AgentIdentity: View {
    let name: String
    var color: Color = ComposerColors.action
    var body: some View {
        if let specialist = SpecialistAgent.allCases.first(where: { $0.name == name }) {
            Image(systemName: specialist.symbol).resizable().scaledToFit().foregroundStyle(color).accessibilityHidden(true)
        } else if name.lowercased() == "orbit" {
            OrbitSymbol().foregroundStyle(color)
        } else if AgentMark.brand(for: name) == "tondo" {
            AgentsSymbol().fill(color).accessibilityHidden(true)
        } else {
            provider
        }
    }

    private var provider: some View {
        let source = AgentMark.path(for: name)
        let bounds = source.boundingBoxOfPath
        return GeometryReader { proxy in
            let scale = min(proxy.size.width / bounds.width, proxy.size.height / bounds.height)
            let transform = CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                tx: (proxy.size.width - bounds.width * scale) / 2 - bounds.minX * scale,
                ty: (proxy.size.height - bounds.height * scale) / 2 - bounds.minY * scale)
            Path(source).applying(transform).fill(color)
        }.accessibilityHidden(true)
    }
}
