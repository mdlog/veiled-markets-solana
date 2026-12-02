// The wallet modal the pages open, backed by the app's own wallet dialog.
//
// NEAR-origin: src/lib/near/compat/wallet-react-ui.tsx (which opened NEAR Connect's wallet list). Here the
// WalletPanels dialog lists the Wallet Standard wallets this browser has.
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { walletStore } from './wallet-store';
import { WalletDialog } from '../../components/WalletPanels';

interface ModalState {
  visible: boolean;
  setVisible: (open: boolean) => void;
}

const Ctx = createContext<ModalState | null>(null);

/** Holds the dialog's open state and renders it once, for every useWalletModal below it. */
export function WalletModalProvider({ children }: { children?: ReactNode }) {
  const [visible, setVisibleState] = useState(false);
  const setVisible = useCallback((open: boolean) => {
    setVisibleState(open);
    if (open) walletStore.requestLoad();
  }, []);
  return (
    <Ctx.Provider value={{ visible, setVisible }}>
      {children}
      <WalletDialog open={visible} onOpenChange={setVisibleState} />
    </Ctx.Provider>
  );
}

export function useWalletModal(): ModalState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWalletModal must be used inside <WalletModalProvider>');
  return v;
}
