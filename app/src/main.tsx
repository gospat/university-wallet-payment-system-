import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { BrandingProvider } from './context/BrandingContext'
import { ToastProvider } from './components/ui/Toast'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrandingProvider>
      <ToastProvider>
        <App />
      </ToastProvider>
    </BrandingProvider>
  </React.StrictMode>,
)
