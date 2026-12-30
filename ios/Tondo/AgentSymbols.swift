import SwiftUI
import simd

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

struct OrbitArtwork: View {
    let paused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    @State private var start: Date? = Date()
    @State private var elapsed: TimeInterval = 0

    var body: some View {
        let still = paused || reduceMotion || lowPower || phase != .active
        let runningSince = still ? nil : start
        TimelineView(.animation(paused: still)) { timeline in
            let now = timeline.date
            let time = elapsed + (runningSince.map { max(0, now.timeIntervalSince($0)) } ?? 0)
            OrbitSymbol(time: time)
        }
        // Freeze at the current pose when writing and resume without a jump.
        .onChange(of: still) { stopped in
            if stopped, let start { elapsed += Date().timeIntervalSince(start) }
            start = stopped ? nil : Date()
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)) { _ in
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
    }
}

/// Three concentric solids. The projected edge of each one passes in front
/// of the smaller rings. Geometry and timing match OrbitMark.tsx.
struct OrbitSymbol: View {
    var time: TimeInterval = 0

    private static let radii = [56.2, 41.0, 25.4]
    private static let profiles: [[SIMD2<Double>]] = radii.enumerated().map { index, radius in
        let shape = [0.45, 1.08, 2.85][index]
        return (0..<112).map { point in
            let a = Double(point) * 2 * .pi / 112
            let x = radius * cos(a) - shape * sin(2 * a)
            let y = radius * sin(a) - shape * cos(2 * a)
            return SIMD2(x, y)
        }
    }

    private static func ink(_ rgb: Int) -> Color {
        Color(.sRGB, red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
              blue: Double(rgb & 255) / 255, opacity: 1)
    }

    private static func ramp(_ stops: [(CGFloat, Int)]) -> Gradient {
        Gradient(stops: stops.map { Gradient.Stop(color: ink($0.1), location: $0.0) })
    }

    private static let silk = ramp([
        (0, 0x4924c4), (0.1, 0x7444ff), (0.18, 0xae7aff), (0.235, 0xefcbff),
        (0.32, 0x9956ff), (0.46, 0x5027db), (0.56, 0x37139a), (0.68, 0x7151fb),
        (0.76, 0x7acfff), (0.82, 0xa393ff), (0.91, 0x7954fd), (1, 0x4924c4)
    ])
    private static let edge = ramp([
        (0, 0x210951), (0.28, 0x4e2eb7), (0.5, 0x8975fc), (0.72, 0x4e2eb7), (1, 0x210951)
    ])
    private static let finish = Gradient(stops: [
        .init(color: ink(0x2f04a2).opacity(0.33), location: 0),
        .init(color: ink(0x290769).opacity(0), location: 0.24),
        .init(color: ink(0xe7dfff).opacity(0.27), location: 0.63),
        .init(color: ink(0x2b0267).opacity(0.4), location: 1)
    ])

    var body: some View {
        Canvas { context, size in
            let side = min(size.width, size.height)
            context.translateBy(x: size.width / 2, y: size.height / 2)
            if side < 20 {
                context.scaleBy(x: side / 124, y: side / 124)
                context.translateBy(x: -60, y: -60)
                context.fill(Path(AgentMark.path(for: "Orbit")), with: .foreground)
                return
            }
            context.scaleBy(x: side / 132, y: side / 132)
            draw(in: context)
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    private func draw(in context: GraphicsContext) {
        func roll(_ a: Double) -> simd_quatd { simd_quatd(angle: a, axis: SIMD3(0, 0, 1)) }
        func tilt(_ a: Double) -> simd_quatd { simd_quatd(angle: a, axis: SIMD3(1, 0, 0)) }

        let t = time * .pi / 9
        let outer = roll(-0.94 + 0.28 * sin(2 * t) + 0.1 * sin(5 * t))
            * tilt(0.34 * sin(2 * t + 0.15) + 0.14 * sin(5 * t))
        let middle = outer * tilt(2 * t - 0.32 * sin(4 * t))
        let core = middle * roll(1.22) * tilt(-3 * t + 0.32 * sin(6 * t) + 0.06) * roll(-0.33)
        let light = -0.45 + 0.32 * sin(3 * t)
        let poses = [outer, middle, core]
        let lights = [light, light - 0.91 + 0.36 * sin(2 * t), light - 1.82 + 0.45 * sin(3 * t)]
        drawRing(0, poses: poses, lights: lights, in: context)
    }

    private func drawRing(_ index: Int, poses: [simd_quatd], lights: [Double], in context: GraphicsContext) {
        let basis = simd_double3x3(poses[index])
        let normal = basis.columns.2
        let orientation = atan2(normal.x, -normal.y) + (normal.z < 0 ? .pi : 0)
        let c = cos(orientation), s = sin(orientation)
        let radius = Self.radii[index]
        let depth = 3.25 * hypot(normal.x, normal.y)
        let points: [CGPoint] = Self.profiles[index].map { point in
            let p = basis * SIMD3(point.x, point.y, 0)
            return CGPoint(x: c * p.x + s * p.y, y: c * p.y - s * p.x)
        }
        var left = 0, right = 0
        for i in points.indices {
            if points[i].x < points[left].x { left = i }
            if points[i].x > points[right].x { right = i }
        }

        // Join the visible half of each edge to the back face. Keeping the two
        // walls separate avoids a hole where they overlap in an edge-on view.
        var face = Path()
        func wall(outer: Bool) -> Path {
            let k = 1 + (outer ? 4.4 : -4.4) / radius
            let start = outer ? right : left
            let end = outer ? left : right
            let dir = normal.z >= 0 ? 1 : -1
            let count = (points.count + dir * (end - start)) % points.count
            func point(_ i: Int, _ offset: Double) -> CGPoint {
                let p = points[(points.count + start + i * dir) % points.count]
                return CGPoint(x: k * p.x, y: k * p.y + offset)
            }
            var side = Path()
            face.move(to: point(0, -depth))
            side.move(to: point(0, -depth))
            for i in 1..<points.count {
                face.addLine(to: point(i, -depth))
                if i <= count { side.addLine(to: point(i, -depth)) }
            }
            for i in (0...count).reversed() { side.addLine(to: point(i, depth)) }
            face.closeSubpath()
            side.closeSubpath()
            return side
        }
        let inside = wall(outer: false)
        let outside = wall(outer: true)
        let x = radius * (c + s * 0.38), y = radius * (c * 0.38 - s)
        func paint(_ original: GraphicsContext, reach: Double? = nil) {
            var layer = original
            layer.rotate(by: .radians(orientation))
            if let r = reach {
                layer.clip(to: Path(ellipseIn: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r)))
                layer.clip(to: Path(CGRect(x: -r, y: 0, width: 2 * r, height: r)))
            }
            layer.fill(inside, with: .color(Self.ink(0x2e157e)))
            layer.fill(outside, with: .linearGradient(Self.edge, startPoint: CGPoint(x: -radius, y: 0),
                                                   endPoint: CGPoint(x: radius, y: 0)))
            let style = FillStyle(eoFill: true)
            layer.fill(face, with: .conicGradient(Self.silk, center: .zero, angle: .radians(lights[index] - orientation)),
                       style: style)
            layer.fill(face, with: .linearGradient(Self.finish, startPoint: CGPoint(x: -x, y: -y),
                                                endPoint: CGPoint(x: x, y: y)), style: style)
            layer.clip(to: face, style: style)
            layer.stroke(face, with: .color(Self.ink(0xeee6ff).opacity(0.5)), lineWidth: 1.35)
        }
        paint(context)
        if index + 1 < poses.count {
            drawRing(index + 1, poses: poses, lights: lights, in: context)
            let reach = Self.radii[index + 1] + 8
            if (radius - 6) * abs(normal.z) - depth < reach { paint(context, reach: reach) }
        }
    }
}

/// Orbit and specialists have distinct marks. External providers use their cursor paths.
struct AgentIdentity: View {
    let name: String
    var color: Color = ComposerColors.action
    var body: some View {
        if let specialist = SpecialistAgent.allCases.first(where: { $0.name == name }) {
            Image(systemName: specialist.symbol).resizable().scaledToFit().foregroundStyle(color).accessibilityHidden(true)
        } else if AgentMark.brand(for: name) == "orbit" {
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
