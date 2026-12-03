import AppKit
import SwiftUI

enum SinkTheme {
    static let ink = Color(red: 11 / 255, green: 28 / 255, blue: 44 / 255)
    static let teal = Color(red: 13 / 255, green: 148 / 255, blue: 136 / 255)
    static let tealBright = Color(red: 20 / 255, green: 184 / 255, blue: 166 / 255)
    static let tealSoft = Color(red: 13 / 255, green: 148 / 255, blue: 136 / 255).opacity(0.14)
    static let privatePurple = Color(red: 109 / 255, green: 40 / 255, blue: 217 / 255)
    static let privateSurface = Color(red: 30 / 255, green: 24 / 255, blue: 48 / 255)
    static let success = Color(red: 22 / 255, green: 163 / 255, blue: 74 / 255)
    static let warning = Color(red: 217 / 255, green: 119 / 255, blue: 6 / 255)
    static let danger = Color(red: 220 / 255, green: 38 / 255, blue: 38 / 255)

    static let surfaceWindow = Color(nsColor: .windowBackgroundColor)
    static let surfaceCard = Color(nsColor: .controlBackgroundColor)
    static let surfaceMuted = Color(nsColor: .underPageBackgroundColor)
    static let borderSubtle = Color.primary.opacity(0.09)
}

/// Custom Sink waveform mark matching the Синк brand identity across iOS, macOS, and web.
struct SinkWaveGlyph: View {
    var size: CGFloat = 24
    var color: Color = SinkTheme.teal

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(color.opacity(0.16))
            HStack(spacing: max(1.5, size * 0.08)) {
                bar(height: 0.34)
                bar(height: 0.64)
                bar(height: 0.86)
                bar(height: 0.50)
            }
            .frame(height: size * 0.62)
        }
        .frame(width: size, height: size)
    }

    private func bar(height: CGFloat) -> some View {
        Capsule()
            .fill(color)
            .frame(width: max(2, size * 0.11), height: size * 0.62 * height)
    }
}
