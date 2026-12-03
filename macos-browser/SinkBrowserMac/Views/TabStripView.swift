import SwiftUI

/// Native macOS horizontal tab strip supporting Regular & Private browsing spaces,
/// pinned tabs, live media playback indicators, context menus, and recently closed tabs.
struct TabStripView: View {
    @ObservedObject var coordinator: AppCoordinator
    @ObservedObject var tabManager: TabManager

    var body: some View {
        HStack(spacing: 6) {
            // Regular / Private mode toggle pill
            modeSwitcher

            Divider()
                .frame(height: 18)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(tabManager.tabs) { tab in
                        TabStripPill(
                            tab: tab,
                            isSelected: tabManager.activeTab?.id == tab.id,
                            isPrivateMode: tabManager.isPrivateMode,
                            onSelect: { tabManager.selectTab(tab) },
                            onClose: { tabManager.closeTab(tab) },
                            onPin: { tabManager.togglePin(tab) },
                            onDuplicate: { tabManager.duplicateTab(tab) },
                            onCloseOthers: { tabManager.closeOtherTabs(keeping: tab) }
                        )
                    }
                }
                .padding(.vertical, 4)
            }

            // New tab button
            Button {
                tabManager.createTab(url: nil, isPrivate: tabManager.isPrivateMode, select: true)
                coordinator.focusAddressBar()
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 12, weight: .semibold))
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .help("Новая вкладка (⌘T)")

            // Recently closed tabs menu
            if !tabManager.recentlyClosed.isEmpty {
                Menu {
                    Button("Открыть последнюю закрытую (⌘⇧T)") {
                        tabManager.reopenLastClosedTab()
                    }
                    Divider()
                    ForEach(Array(tabManager.recentlyClosed.prefix(8).enumerated()), id: \.offset) { _, entry in
                        Button(entry.title) {
                            tabManager.createTab(url: entry.url, isPrivate: false, select: true)
                        }
                    }
                } label: {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.system(size: 12))
                        .frame(width: 24, height: 24)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .frame(width: 26)
                .help("Недавно закрытые вкладки")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 3)
        .background(
            tabManager.isPrivateMode
                ? SinkTheme.privatePurple.opacity(0.14)
                : SinkTheme.surfaceMuted.opacity(0.6)
        )
    }

    private var modeSwitcher: some View {
        HStack(spacing: 2) {
            Button {
                tabManager.setPrivateMode(false)
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "safari")
                        .font(.system(size: 11))
                    Text("\(tabManager.regularTabs.count)")
                        .font(.system(size: 10.5, weight: .semibold))
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(
                    !tabManager.isPrivateMode ? SinkTheme.tealSoft : Color.clear,
                    in: RoundedRectangle(cornerRadius: 6)
                )
                .foregroundStyle(!tabManager.isPrivateMode ? SinkTheme.teal : .secondary)
            }
            .buttonStyle(.plain)
            .help("Обычные вкладки")

            Button {
                tabManager.setPrivateMode(true)
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "eyeglasses")
                        .font(.system(size: 11))
                    if !tabManager.privateTabs.isEmpty {
                        Text("\(tabManager.privateTabs.count)")
                            .font(.system(size: 10.5, weight: .semibold))
                    }
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(
                    tabManager.isPrivateMode ? SinkTheme.privatePurple.opacity(0.22) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 6)
                )
                .foregroundStyle(tabManager.isPrivateMode ? SinkTheme.privatePurple : .secondary)
            }
            .buttonStyle(.plain)
            .help("Приватный режим (без сохранения истории и cookies)")
        }
    }
}

private struct TabStripPill: View {
    @ObservedObject var tab: BrowserTab
    let isSelected: Bool
    let isPrivateMode: Bool
    let onSelect: () -> Void
    let onClose: () -> Void
    let onPin: () -> Void
    let onDuplicate: () -> Void
    let onCloseOthers: () -> Void

    @State private var isHovering = false

    private var accentColor: Color {
        isPrivateMode ? SinkTheme.privatePurple : SinkTheme.teal
    }

    var body: some View {
        HStack(spacing: 6) {
            if tab.isLoading {
                ProgressView()
                    .controlSize(.mini)
                    .scaleEffect(0.75)
                    .frame(width: 13, height: 13)
            } else if tab.isPlayingMedia {
                Image(systemName: "waveform")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(accentColor)
            } else if tab.isPinned {
                Image(systemName: "pin.fill")
                    .font(.system(size: 9.5))
                    .foregroundStyle(accentColor)
            } else {
                Image(systemName: tab.isStartPage ? "sparkles" : (tab.isPrivate ? "eyeglasses" : "globe"))
                    .font(.system(size: 11))
                    .foregroundStyle(isSelected ? accentColor : .secondary)
            }

            if !tab.isPinned {
                Text(tab.displayTitle)
                    .font(.system(size: 12, weight: isSelected ? .semibold : .regular))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(minWidth: 64, maxWidth: 170, alignment: .leading)
            } else {
                Text(tab.displayTitle)
                    .font(.system(size: 11.5, weight: .medium))
                    .lineLimit(1)
                    .frame(maxWidth: 70, alignment: .leading)
            }

            if !tab.isPinned && (isSelected || isHovering) {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 16, height: 16)
                        .background(Color.primary.opacity(isHovering ? 0.08 : 0), in: Circle())
                }
                .buttonStyle(.plain)
                .help("Закрыть вкладку (⌘W)")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(isSelected ? SinkTheme.surfaceCard : (isHovering ? Color.primary.opacity(0.05) : Color.clear))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(isSelected ? accentColor.opacity(0.45) : SinkTheme.borderSubtle.opacity(isHovering ? 1 : 0), lineWidth: 1)
        )
        .contentShape(Rectangle())
        .onTapGesture(perform: onSelect)
        .onHover { hovering in
            isHovering = hovering
        }
        .contextMenu {
            Button(tab.isPinned ? "Открепить вкладку" : "Закрепить вкладку", action: onPin)
            Button("Дублировать вкладку", action: onDuplicate)
            Divider()
            Button("Закрыть другие вкладки", action: onCloseOthers)
            Button("Закрыть вкладку", role: .destructive, action: onClose)
        }
    }
}
