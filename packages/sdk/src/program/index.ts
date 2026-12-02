// @veiled/sdk/program: the veiled program's client side (ARCHITECTURE §5, §9 `program`).
//   ix.*            instruction builders for every instruction (ix.deposit, ix.transact, ix.registerMarket,
//                   ix.advanceTreeInstructions (bootstrap / rollover), ix.proposeConfig / applyConfig, ...)
//   PDAs            configPda, treePda(id), authorityPda, poolUsdcPda, treasuryPda, marketRecordPda, positionPda,
//                   nullifierPda, depositorPda, eventAuthorityPda, marketAccounts, associatedTokenAddress
//   transact tx     transactInstructions / transactTransaction + lookup-table address lists
//   attestation     screenMessage / screeningInstruction (Ed25519 instruction before deposit / WITHDRAW)
//   accounts        decodeConfig / decodeMarketRecord / decodeDepositor / decodeTree, acceptedScreeningSigners
//   events          eventsFromTransaction, parseCpiEvents (Deposited/Leaves/Withdrawn/Settled are self-CPIs),
//                   parseEvents (log events), decodeEvent / decodeEventInstruction
//   IDL             IDL (value) and Veiled (type) for @anchor-lang/core
import * as ix from './instructions.js';

export { ix };
export { IDL, type Veiled } from './idl.js';
export * from './constants.js';
export * from './pda.js';
export { screenMessage, screeningInstruction, type Attestation } from './attestation.js';
export {
  PACKET_BYTES, globalLookupTableAddresses, marketLookupTableAddresses, transactInstructions, transactTransaction,
  transactionSize, type TransactTxParams,
} from './transaction.js';
export {
  CPI_EVENTS, acceptedScreeningSigners, decodeConfig, decodeDepositor, decodeEvent, decodeEventInstruction,
  decodeMarketRecord, decodeTree, eventsFromTransaction, parseCpiEvents, parseEvents,
  type Config, type ConfigChangedEvent, type ConfigProposedEvent, type DepositedEvent, type Depositor,
  type InnerInstructionLike, type LeavesEvent, type MarketRecord, type MarketRegisteredEvent, type PendingConfig,
  type SettledEvent, type TransactionResponseLike, type TreeAdvancedEvent, type TreeState, type VeiledEvent,
  type WithdrawnEvent,
} from './accounts.js';
export type {
  ConfigUpdate, CuratedMarketParams, DepositParams, InitializeParams, InstructionName, TimelockedUpdate, TransactMarket,
  TransactParams,
} from './instructions.js';
