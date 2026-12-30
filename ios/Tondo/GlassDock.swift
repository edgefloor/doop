import SwiftUI

/// Keep glass passive, especially when several independent actions share a capsule.
/// SwiftUI owns tracking, cancellation and activation for each individual button.
struct StudioPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var enabled
    var pressedScale: CGFloat = 0.97
    var disabledOpacity = 0.45

    func makeBody(configuration: Configuration) -> some View {
        let pressed = enabled && configuration.isPressed
        return configuration.label
            .scaleEffect(pressed && !reduceMotion ? pressedScale : 1)
            .opacity(enabled ? (pressed ? 0.82 : 1) : disabledOpacity)
            .animation(.easeOut(duration: pressed ? 0.10 : 0.16), value: pressed)
    }
}

enum StudioMotion {
    static let fade = Animation.easeOut(duration: 0.18)

    static func panel(reduceMotion: Bool) -> AnyTransition {
        reduceMotion ? .opacity : .offset(y: 12).combined(with: .opacity)
    }
}

/// Native Liquid Glass on iOS 26, with an accessible material fallback on older systems.
struct FloatingGlass: ViewModifier {
    /// False when built with an SDK older than iOS 26, so those builds use the material fallback.
    #if compiler(>=6.2)
    static let liquidGlassAvailable = true
    #else
    static let liquidGlassAvailable = false
    #endif
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        if reduceTransparency {
            content.background(Color(uiColor: .secondarySystemBackground), in: Capsule())
                .overlay(Capsule().strokeBorder(.primary.opacity(0.12)))
        } else if #available(iOS 26.0, *), Self.liquidGlassAvailable {
            #if compiler(>=6.2) // needs the iOS 26 SDK; CI still builds with Xcode 16
            content.glassEffect(.regular, in: Capsule())
            #else
            content
            #endif
        } else {
            content.background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(.white.opacity(0.35)))
                .shadow(color: .black.opacity(0.12), radius: 16, y: 6)
        }
    }
}

/// A continuous rounded panel keeps the composer's corners stable as its text grows.
struct ComposerGlass: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    private let shape: RoundedRectangle

    init(cornerRadius: CGFloat = 24) {
        shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    }

    func body(content: Content) -> some View {
        if reduceTransparency {
            content.background(Color(uiColor: .secondarySystemBackground), in: shape)
                .overlay(shape.strokeBorder(.primary.opacity(0.12)))
        } else if #available(iOS 26.0, *), FloatingGlass.liquidGlassAvailable {
            #if compiler(>=6.2)
            content.glassEffect(.regular, in: shape)
            #else
            content
            #endif
        } else {
            content.background(.regularMaterial, in: shape)
                .overlay(shape.strokeBorder(.primary.opacity(0.12)))
                .shadow(color: .black.opacity(0.10), radius: 18, y: 6)
        }
    }
}

struct GlassDock<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        HStack(spacing: 4) { content }
            .padding(4).modifier(FloatingGlass())
    }
}

struct GlassDockButton: View {
    let label: String
    let symbol: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 19, weight: .regular))
                .frame(width: 44, height: 44)
                .foregroundStyle(Color.primary)
                .contentShape(Capsule())
        }
        .buttonStyle(StudioPressStyle())
        .accessibilityLabel(label).help(label)
    }
}

/// The same high-contrast control sends tasks, comments and replies.
struct ComposerSendButton: View {
    let enabled: Bool
    let sending: Bool
    let label: String
    let action: () -> Void

    var body: some View {
        let active = enabled || sending
        let ink = Color(uiColor: .systemBackground)
        Button(action: action) {
            Text("Send")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(active ? ink : ComposerColors.muted)
                .opacity(sending ? 0 : (enabled ? 1 : 0.78))
                .padding(.horizontal, 17)
                .padding(.vertical, 7)
                .frame(minHeight: 36)
                .background(active ? ComposerColors.action : Color.primary.opacity(0.07), in: Capsule())
                .animation(.easeOut(duration: 0.16), value: active)
                .overlay { if sending { ProgressView().tint(ink) } }
                .fixedSize(horizontal: true, vertical: false)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(StudioPressStyle(disabledOpacity: 1))
        .disabled(!enabled || sending)
        .accessibilityLabel(label)
        .accessibilityValue(sending ? "Sending" : "")
    }
}
