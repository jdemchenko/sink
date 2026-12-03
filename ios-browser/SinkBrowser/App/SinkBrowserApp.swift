import SwiftUI

@main
struct SinkBrowserApp: App {
    @StateObject private var coordinator = AppCoordinator()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            BrowserRootView(coordinator: coordinator)
                .tint(SinkTheme.tealBright)
                .fullScreenCover(
                    isPresented: Binding(
                        get: { !coordinator.settings.hasCompletedOnboarding },
                        set: { presented in
                            if !presented {
                                coordinator.settings.hasCompletedOnboarding = true
                            }
                        }
                    )
                ) {
                    OnboardingView {
                        coordinator.settings.hasCompletedOnboarding = true
                    }
                }
                .onOpenURL { url in
                    coordinator.handleIncomingURL(url)
                }
                .onChange(of: scenePhase) { newPhase in
                    coordinator.handleScenePhaseChange(newPhase)
                }
        }
    }
}
