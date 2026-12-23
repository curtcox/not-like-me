export type Level = "ordinary" | "unusual" | "alarming";
export type Outcome = "accepted" | "refused" | "disputed";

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
  /** Stable caller-assigned identifier. Reuse it for retries of the same event. */
  readonly id?: string;
}

export interface HistoryEntry {
  readonly action: string;
  readonly target?: string;
  readonly deviceId?: string;
  readonly place?: string;
  readonly id?: string;
  readonly time: number;
  readonly hour: number;
  /** Local weekday with Sunday at index 0. */
  readonly weekday: number;
  readonly outcome: Exclude<Outcome, "disputed">;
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

export interface CurrentSummary extends WithdrawalHistory {
  readonly version: 3;
  /** Fixed-size membership filter for withdrawn IDs. */
  readonly withdrawnIds?: readonly number[];
  /** Capacity evicted an ID-less withdrawal at the current watermark. */
  readonly anonymousWithdrawalOverflow?: true;
}

/** Versioned JSON data owned by the caller. Pass it back without editing its fields. */
export type Summary = LegacySummary | PreviousSummary | CurrentSummary;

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
