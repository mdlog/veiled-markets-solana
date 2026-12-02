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
import { initializeMarketIds } from './lib/solana/market-registry-client'

// Keep walletName in localStorage so autoConnect can reconnect on refresh

function applyInitialTheme() {
  const root = document.documentElement
  root.classList.add('dark')
  root.classList.remove('light')
  root.style.colorScheme = 'dark'
}

// Load the market list (ids, questions, labels, metadata) from the services API
initializeMarketIds()

// Apply persisted UI theme before the app renders.
applyInitialTheme()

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
