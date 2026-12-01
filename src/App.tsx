import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { DocumentTitle } from './components/DocumentTitle'
import { AppProvider } from './lib/AppContext'
import { AuthProvider } from './lib/AuthContext'
import { ImportPage } from './pages/ImportPage'
import { LandingPage } from './pages/LandingPage'
import { LibraryPage } from './pages/LibraryPage'
import { LoginPage } from './pages/LoginPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { PlaylistPage } from './pages/PlaylistPage'
import { PrivacyPage } from './pages/PrivacyPage'
import { QueuePage } from './pages/QueuePage'

export default function App() {
  return (
    <AppProvider>
      <AuthProvider>
        <BrowserRouter>
          <DocumentTitle />
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/bridge" element={<NotFoundPage />} />
            <Route path="/app" element={<AppShell />}>
              <Route index element={<Navigate to="import" replace />} />
              <Route path="import" element={<ImportPage />} />
              <Route path="library" element={<LibraryPage />} />
              <Route path="library/:id" element={<PlaylistPage />} />
              <Route path="queue" element={<QueuePage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </AppProvider>
  )
}
