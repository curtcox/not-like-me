export type Level = "ordinary" | "unusual" | "alarming";
export type Outcome = "accepted" | "refused" | "disputed";

/** Trusted, durable origin metadata. Sequences increase per user across generations. */
export interface AttemptReceipt {
  readonly sequence: number;
  readonly generation: number;
  /** Original stable ID, when one was assigned. */
  readonly id?: string;
}

/** Stable operation sequence and first-attempt receipt from the application's idempotency record. */
export interface OperationOrigin {
  readonly sequence: number;
  readonly attempt: AttemptReceipt;
  /** Original attempt timestamp, in integer Unix milliseconds. */
  readonly time: number;
}

export interface Event {
  readonly action: string;
  readonly target?: string;
  /** Integer Unix milliseconds. */
  readonly time: number;
  /** IANA time-zone name, such as UTC or America/New_York. */
  readonly timeZone: string;
  readonly deviceId?: string;
  readonly place?: string;
  readonly outcome: Outcome;
  readonly tags?: readonly string[];
  /** Legacy generation-zero ID. A bound event identity supplies the ID when present. */
  readonly id?: string;
  /** Legacy incoming stamp. A positive stamp without a bound identity prevents learning. */
  readonly generation?: number;
  /** Legacy origin stamp. A positive stamp without a bound identity prevents learning. */
  readonly originGeneration?: number;
  /** ID and generation encoded together at origination by createEventIdentity. Reuse unchanged. */
  readonly eventIdentity?: string;
  /** Original receipt from the caller's attempt log. Reuse it for retries and disputes. */
  readonly attempt?: AttemptReceipt;
}

/** Original observation from a trusted operation journal independent of the request producer. */
export interface OperationEvidence {
  /** Increasing per-user journal position. Copies of an observation retain this position. */
  readonly sequence: number;
  readonly event: Event;
}

export interface HistoryEntry {
  readonly action: string;
  readonly target?: string;
  readonly deviceId?: string;
  readonly place?: string;
  readonly id?: string;
  readonly generation?: number;
  readonly attempt?: AttemptReceipt;
  readonly time: number;
  readonly hour: number;
  /** Local weekday with Sunday at index 0. */
  readonly weekday: number;
  readonly outcome: Exclude<Outcome, "disputed">;
}

export interface RecentEntry extends HistoryEntry {
  /** Historical version 6 flag. Current scoring ignores it. */
  readonly baselineConfirmed?: true;
}

interface SummaryHistory {
  readonly through: number;
  readonly baseline: readonly HistoryEntry[];
  readonly recent: readonly HistoryEntry[];
}

export interface LegacySummary extends SummaryHistory {
  readonly version: 1;
}

export type Withdrawal = { readonly at: number } & (
  | { readonly id: string }
  | { readonly event: Omit<HistoryEntry, "id" | "outcome"> }
);

interface WithdrawalHistory extends SummaryHistory {
  readonly withdrawals: readonly Withdrawal[];
  readonly recentTruncatedThrough?: number;
}

export interface PreviousSummary extends WithdrawalHistory {
  readonly version: 2;
}

interface FilteredWithdrawalHistory extends WithdrawalHistory {
  /** Fixed-size membership filter for withdrawn IDs. */
  readonly withdrawnIds?: readonly number[];
  /** Capacity evicted an ID-less withdrawal at the current watermark. */
  readonly anonymousWithdrawalOverflow?: true;
}

export interface FilteredSummary extends FilteredWithdrawalHistory {
  readonly version: 3;
}

export interface GenerationalSummary extends FilteredWithdrawalHistory {
  readonly version: 4;
  readonly generation: number;
}

interface SequencedWithdrawalHistory extends FilteredWithdrawalHistory {
  readonly generation: number;
  /** Highest receipt consumed, including attempts that contributed no evidence. */
  readonly attemptThrough: number;
}

export interface SequencedSummary extends SequencedWithdrawalHistory {
  readonly version: 5;
}

export interface ConfirmationSummary extends SequencedWithdrawalHistory {
  readonly version: 6;
  readonly recent: readonly RecentEntry[];
}

export interface FrozenSummary extends SequencedWithdrawalHistory {
  readonly version: 7;
}

export interface OperationSummary extends SequencedWithdrawalHistory {
  readonly version: 8;
  readonly operationThrough?: number;
  readonly pendingOperations: readonly OperationOrigin[];
}

interface PendingOperation extends OperationOrigin {
  readonly requestSequence: number;
}

interface RequestWithdrawalHistory extends SequencedWithdrawalHistory {
  /** Highest registered operation sequence. Undefined until a legacy summary is migrated. */
  readonly operationThrough?: number;
  /** Highest consumed sequence from the original request source, independent of idempotency records. */
  readonly requestThrough?: number;
  readonly pendingOperations: readonly PendingOperation[];
}

export interface RequestSummary extends RequestWithdrawalHistory {
  readonly version: 9;
}

export const SUMMARY_VERSION = 10;

export interface CurrentSummary extends RequestWithdrawalHistory {
  readonly version: typeof SUMMARY_VERSION;
  /** Highest consumed operation journal position. Undefined until a legacy summary is migrated. */
  readonly evidenceThrough?: number;
}

/** Versioned JSON data owned by the caller. Pass it back without editing its fields. */
export type Summary = LegacySummary | PreviousSummary | FilteredSummary | GenerationalSummary | SequencedSummary
  | ConfirmationSummary | FrozenSummary | OperationSummary | RequestSummary | CurrentSummary;

export interface WithdrawalFilterStatus {
  readonly generation: number;
  readonly bitsSet: number;
  readonly bitCount: number;
  readonly saturated: boolean;
}

export type ReplayEntry = Event
  | { readonly type: "rotate_withdrawal_generation" }
  | { readonly type: "confirm_baseline"; readonly attempt: AttemptReceipt }
  | { readonly type: "register_operation"; readonly operation: OperationOrigin; readonly requestSequence?: number }
  | { readonly type: "confirm_operation"; readonly operation: OperationOrigin; readonly requestSequence?: number;
      readonly evidence?: OperationEvidence };

export type WeightedReasonCode =
  | "first_action"
  | "first_target"
  | "first_device"
  | "first_place"
  | "first_action_target"
  | "first_action_device"
  | "first_action_place"
  | "first_device_place"
  | "unusual_hour"
  | "unusual_weekday"
  | "unusual_rate"
  | "burst"
  | "long_gap"
  | "recent_refusals"
  | "new_device_sensitive_action";

export interface Reason {
  readonly code: string;
  readonly text: string;
  /** A nonnegative contribution to the advisory level. */
  readonly weight: number;
}

/** Advisory result for adding verification only. It conveys no authorization. */
export interface Assessment {
  readonly level: Level;
  readonly reasons: readonly Reason[];
}

/** Caller-supplied evidence with a unique code starting with `extra:`. */
export type ExtraSignal = Reason;

export interface Expectations {
  readonly sensitive?: boolean;
  readonly minTimeSamples?: number;
  readonly hourTolerance?: number;
  readonly minTimeShare?: number;
  readonly rateLimit?: number;
  readonly burstLimit?: number;
  readonly gapDays?: number;
  readonly refusalLimit?: number;
  readonly weights?: Readonly<Partial<Record<WeightedReasonCode, number>>>;
}

/** Scoring expectations. Action entries override individual defaults and weights. */
export interface Policy extends Expectations {
  readonly minHistoryDays?: number;
  readonly unusualThreshold?: number;
  readonly alarmingThreshold?: number;
  readonly actions?: Readonly<Record<string, Expectations>>;
}

export interface ReplayReport {
  readonly levels: Readonly<Record<Level, number>>;
  readonly reasons: Readonly<Record<string, number>>;
}

/** The replay report and the retained history after applying the same records. */
export interface ReplayResult {
  readonly report: ReplayReport;
  readonly summary: CurrentSummary | undefined;
}
