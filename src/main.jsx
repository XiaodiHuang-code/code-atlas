import React from 'react'
import ReactDOM from 'react-dom/client'
import './monacoConfig'
import App from './App.jsx'
import { I18nProvider } from './i18n.jsx'
import { ThemeProvider } from './theme.jsx'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <I18nProvider><ThemeProvider><App /></ThemeProvider></I18nProvider>
  </React.StrictMode>,
)
