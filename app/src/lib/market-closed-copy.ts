// What the trade panel says once trading is over, by the market's stage (a closed market is waiting for its result,
// not "expired").
import { MARKET_STATUS } from './aleo-client-types'

export interface ClosedPanelCopy {
  /** The panel's title, in place of "Buy Shares". */
  title: string
  heading: string
  body: string
}

export function closedPanelCopy(status: number): ClosedPanelCopy {
  switch (status) {
    case MARKET_STATUS.RESOLVED:
      return { title: 'Market resolved', heading: 'The result is in', body: 'Trading has ended. Winning shares are redeemed from Portfolio.' }
    case MARKET_STATUS.CANCELLED:
      return { title: 'Market cancelled', heading: 'Positions are refunded', body: 'Trading has ended without a result. Each position is refunded from Portfolio.' }
    case MARKET_STATUS.DISPUTED:
      return { title: 'Trading closed', heading: 'Waiting for the committee', body: 'The voted result was disputed. The Resolve tab shows where the committee stands.' }
    default:
      return {
        title: 'Trading closed',
        heading: 'Waiting for the result',
        body: 'Trading has ended. The market resolves from its source once the event is over; the Resolve tab shows each step.',
      }
  }
}
