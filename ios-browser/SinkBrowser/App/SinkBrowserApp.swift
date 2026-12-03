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
                    isPresented: $coordinator.isOnboardingPresented,
                    onDismiss: {
                        coordinator.completeOnboarding()
                    }
                ) {
                    OnboardingView {
                        coordinator.completeOnboarding()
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
