import SwiftUI
import UIKit

struct TabSwitcherView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var tabManager: TabManager
    @Environment(\.dismiss) private var dismiss

    @State private var searchText = ""
    @State private var showCloseAllConfirm = false

    private var filteredTabs: [BrowserTab] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return tabManager.visibleTabs }
        return tabManager.visibleTabs.filter {
            $0.title.lowercased().contains(q) || ($0.url?.absoluteString.lowercased().contains(q) ?? false)
        }
    }

    private let columns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
    ]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                // Regular / Private segmented control
                Picker("Режим вкладок", selection: Binding(
                    get: { tabManager.isPrivateMode },
                    set: { tabManager.switchPrivateMode($0) }
                )) {
                    Text("Обычные (\(tabManager.regularTabs.count))").tag(false)
                    Text("Инкогнито (\(tabManager.privateTabs.count))").tag(true)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                ScrollView {
                    if filteredTabs.isEmpty {
                        VStack(spacing: 10) {
                            Image(systemName: "magnifyingglass")
                                .font(.title2)
                                .foregroundStyle(.secondary)
                            Text("Вкладки не найдены")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, 56)
                    } else {
                        LazyVGrid(columns: columns, spacing: 14) {
                            ForEach(filteredTabs) { tab in
                                TabCardView(
                                    tab: tab,
                                    isSelected: tab.id == tabManager.selectedTabID,
                                    onSelect: {
                                        tabManager.selectTab(tab)
                                        dismiss()
                                    },
                                    onCopyURL: {
                                        if let url = tab.url {
                                            UIPasteboard.general.string = url.absoluteString
                                            coordinator.showToast("Ссылка скопирована")
                                        }
                                    },
                                    onClose: {
                                        withAnimation(.easeOut(duration: 0.2)) {
                                            tabManager.closeTab(tab)
                                        }
                                    }
                                )
                            }
                        }
                        .padding(14)
                    }
                }
                .scrollDismissesKeyboard(.interactively)

                // Bottom action bar
                Divider()
                HStack {
                    if !tabManager.recentlyClosed.isEmpty && !tabManager.isPrivateMode {
                        Button {
                            tabManager.restoreLastClosedTab()
                            dismiss()
                        } label: {
                            Label("Вернуть", systemImage: "arrow.uturn.backward")
                                .font(.subheadline)
                        }
                    } else {
                        Color.clear.frame(width: 72, height: 1)
                    }

                    Spacer()

                    Button {
                        tabManager.createTab(isPrivate: tabManager.isPrivateMode, select: true)
                        dismiss()
                    } label: {
                        Image(systemName: "plus")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 48, height: 36)
                            .background(
                                tabManager.isPrivateMode ? AnyShapeStyle(SinkTheme.privatePurple) : AnyShapeStyle(SinkTheme.tealGradient),
                                in: Capsule()
                            )
                    }
                    .accessibilityLabel("Новая вкладка")

                    Spacer()

                    Button("Готово") {
                        dismiss()
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(minWidth: 72, alignment: .trailing)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
                .background(.bar)
            }
            .background(SinkTheme.surfaceGrouped)
            .navigationTitle(tabManager.isPrivateMode ? "Приватные вкладки" : "Вкладки")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchText, prompt: "Поиск среди открытых вкладок")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(role: .destructive) {
                        if tabManager.visibleTabs.count > 1 {
                            showCloseAllConfirm = true
                        } else {
                            tabManager.closeAllVisibleTabs()
                        }
                    } label: {
                        Text("Закрыть все")
                            .font(.subheadline)
                    }
                }
            }
            .confirmationDialog(
                tabManager.isPrivateMode
                    ? "Закрыть все приватные вкладки (\(tabManager.visibleTabs.count))?"
                    : "Закрыть все вкладки (\(tabManager.visibleTabs.count))?",
                isPresented: $showCloseAllConfirm,
                titleVisibility: .visible
            ) {
                Button("Закрыть все (\(tabManager.visibleTabs.count))", role: .destructive) {
                    tabManager.closeAllVisibleTabs()
                }
                Button("Отмена", role: .cancel) {}
            }
        }
    }
}

private struct TabCardView: View {
    @ObservedObject var tab: BrowserTab
    let isSelected: Bool
    let onSelect: () -> Void
    let onCopyURL: () -> Void
    let onClose: () -> Void

    var body: some View {
        ZStack(alignment: .topTrailing) {
            // Selectable tab card kept strictly separate from the close button so neither
            // card selection nor `.contextMenu` can ever swallow a tap on `×`.
            Button(action: onSelect) {
                VStack(spacing: 0) {
                    // Card Header (reserves trailing 44pt for the independent close button)
                    HStack(spacing: 6) {
                        if tab.isPlayingMedia {
                            Image(systemName: "speaker.wave.2.fill")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(SinkTheme.tealBright)
                        } else {
                            Image(systemName: tab.isStartPage ? "sparkles" : (tab.isSecureHTTPS ? "lock.fill" : "globe"))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }

                        Text(tab.title)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                            .foregroundStyle(.primary)

                        Spacer(minLength: 0)
                    }
                    .padding(.leading, 10)
                    .padding(.trailing, 44)
                    .frame(height: 44)
                    .background(Color(uiColor: .secondarySystemGroupedBackground))

                    Divider()

                    // Preview Area
                    ZStack {
                        if let snapshot = tab.snapshot {
                            Image(uiImage: snapshot)
                                .resizable()
                                .scaledToFill()
                        } else if tab.isStartPage {
                            ZStack {
                                SinkTheme.brandGradient
                                VStack(spacing: 6) {
                                    SinkWaveGlyph(size: 32, color: SinkTheme.tealSoft)
                                    Text("Стартовая")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(.white.opacity(0.85))
                                }
                            }
                        } else {
                            ZStack {
                                Color(uiColor: .tertiarySystemGroupedBackground)
                                VStack(spacing: 6) {
                                    Image(systemName: "globe")
                                        .font(.title2)
                                        .foregroundStyle(SinkTheme.teal)
                                    Text(tab.displayHost)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                        .padding(.horizontal, 8)
                                }
                            }
                        }
                    }
                    .frame(height: 146)
                    .clipped()
                }
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
            .buttonStyle(.plain)
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(
                        isSelected
                            ? (tab.isPrivate ? SinkTheme.privatePurple : SinkTheme.tealBright)
                            : Color.primary.opacity(0.1),
                        lineWidth: isSelected ? 2.5 : 1
                    )
                    .allowsHitTesting(false)
            )
            .contextMenu {
                Button(action: onSelect) {
                    Label("Открыть вкладку", systemImage: "arrow.up.forward.app")
                }
                if tab.url != nil {
                    Button(action: onCopyURL) {
                        Label("Скопировать ссылку", systemImage: "doc.on.doc")
                    }
                }
                Button(role: .destructive, action: onClose) {
                    Label("Закрыть вкладку", systemImage: "xmark")
                }
            }

            // Independent 44x44pt close button placed ABOVE the card button and OUTSIDE
            // its `.contextMenu` / rounded clip shape for reliable single-tap dismissal.
            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 26, height: 26)
                    .background(Color.primary.opacity(0.1), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Закрыть вкладку \(tab.title)")
            .zIndex(2)
        }
        .shadow(color: .black.opacity(0.08), radius: 6, y: 3)
    }
}
