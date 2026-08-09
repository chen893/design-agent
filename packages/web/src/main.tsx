import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import App from './app/App'
import { ErrorBoundary } from './shared/ui/ErrorBoundary'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
)
