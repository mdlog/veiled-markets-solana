// First: the browser globals the Solana libraries expect (lib/solana/boot.ts).
import './lib/solana/boot'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
// The wallet provider/modal the pages use, on Solana (lib/solana/wallet-react*).
import { AleoWalletProvider } from '@/lib/solana/wallet-react'
import { WalletModalProvider } from '@/lib/solana/wallet-react-ui'
import App from './App'
import { WalletBridge } from './components/WalletBridge'
import './styles/globals.css'
import { applyTheme, useThemeStore } from './lib/theme'
import { initializeMarketIds } from './lib/solana/market-registry-client'
import { reloadForStaleBuild } from './components/ErrorBoundary'

// Keep walletName in localStorage so autoConnect can reconnect on refresh


// Load the market list (ids, questions, labels, metadata) from the services API
initializeMarketIds()

// The saved theme (light unless the visitor chose dark); public/theme-init.js already set it before first paint.
applyTheme(useThemeStore.getState().theme)

// A lazily loaded file of an older build is gone once the site is updated under an open tab: reload once into the new build.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForStaleBuild()) event.preventDefault()
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AleoWalletProvider>
      <WalletModalProvider>
        <BrowserRouter>
          <WalletBridge />
          <App />
        </BrowserRouter>
      </WalletModalProvider>
    </AleoWalletProvider>
  </React.StrictMode>,
)
