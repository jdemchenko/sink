import SwiftUI
import UIKit

enum SinkTheme {
    // Sink brand palette (matches src/styles/tokens.css)
    static let ink = Color(red: 11/255, green: 28/255, blue: 44/255)          // #0B1C2C
    static let inkSoft = Color(red: 22/255, green: 50/255, blue: 71/255)      // #163247
    static let inkMuted = Color(red: 61/255, green: 90/255, blue: 115/255)    // #3D5A73
    static let teal = Color(red: 13/255, green: 148/255, blue: 136/255)       // #0D9488
    static let tealBright = Color(red: 20/255, green: 184/255, blue: 166/255) // #14B8A6
    static let tealSoft = Color(red: 94/255, green: 234/255, blue: 212/255)   // #5EEAD4
    static let skyGlow = Color(red: 56/255, green: 189/255, blue: 248/255)    // #38BDF8

    static let privatePurple = Color(red: 124/255, green: 58/255, blue: 237/255)
    static let danger = Color(red: 220/255, green: 38/255, blue: 38/255)
    static let warning = Color(red: 217/255, green: 119/255, blue: 6/255)

    static let brandGradient = LinearGradient(
        colors: [ink, inkSoft],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    static let tealGradient = LinearGradient(
        colors: [tealBright, teal],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    static let surfaceCard = Color(uiColor: .secondarySystemGroupedBackground)
    static let surfaceGrouped = Color(uiColor: .systemGroupedBackground)
    static let surfaceElevated = Color(uiColor: .tertiarySystemGroupedBackground)
}

struct SinkWaveGlyph: View {
    var size: CGFloat = 24
    var color: Color = SinkTheme.tealBright

    var body: some View {
        Canvas { context, canvasSize in
            let w = canvasSize.width
            let h = canvasSize.height

            var upper = Path()
            upper.move(to: CGPoint(x: w * 0.16, y: h * 0.56))
            upper.addCurve(
                to: CGPoint(x: w * 0.84, y: h * 0.56),
                control1: CGPoint(x: w * 0.36, y: h * 0.18),
                control2: CGPoint(x: w * 0.64, y: h * 0.18)
            )
            context.stroke(
                upper,
                with: .color(color),
                style: StrokeStyle(lineWidth: max(2, w * 0.11), lineCap: .round)
            )

            var lower = Path()
            lower.move(to: CGPoint(x: w * 0.28, y: h * 0.76))
            lower.addCurve(
                to: CGPoint(x: w * 0.72, y: h * 0.76),
                control1: CGPoint(x: w * 0.42, y: h * 0.50),
                control2: CGPoint(x: w * 0.58, y: h * 0.50)
            )
            context.stroke(
                lower,
                with: .color(color.opacity(0.75)),
                style: StrokeStyle(lineWidth: max(1.6, w * 0.09), lineCap: .round)
            )
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
