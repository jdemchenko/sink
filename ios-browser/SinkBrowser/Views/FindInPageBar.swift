import SwiftUI

struct FindInPageBar: View {
    @ObservedObject var coordinator: AppCoordinator
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(.secondary)

            TextField("Найти на странице", text: Binding(
                get: { coordinator.findQuery },
                set: { coordinator.performFind(query: $0) }
            ))
            .font(.subheadline)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($isFocused)
            .onSubmit {
                coordinator.findNextMatch()
            }

            if !coordinator.findQuery.isEmpty {
                Text(coordinator.findTotalMatches > 0
                     ? "\(coordinator.findCurrentIndex) из \(coordinator.findTotalMatches)"
                     : "0")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            Button {
                coordinator.findPreviousMatch()
            } label: {
                Image(systemName: "chevron.up")
                    .font(.subheadline.weight(.semibold))
            }
            .disabled(coordinator.findTotalMatches == 0)

            Button {
                coordinator.findNextMatch()
            } label: {
                Image(systemName: "chevron.down")
                    .font(.subheadline.weight(.semibold))
            }
            .disabled(coordinator.findTotalMatches == 0)

            Button("Готово") {
                coordinator.closeFindInPage()
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(SinkTheme.teal)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.ultraThickMaterial)
        .overlay(alignment: .bottom) { Divider() }
        .onAppear { isFocused = true }
    }
}
