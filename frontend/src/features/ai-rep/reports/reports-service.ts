// The Results tab data: one report for a date range, and the prices behind the cost estimate. Owner or admin only.
import api from "@/lib/axios";
import type { GapsReport, ReengageReport } from "../types";

export type Rate = number | null; // 0..1, or null when it cannot be measured ("not measured")

export interface FunnelStage {
  key: "enrolled" | "contacted" | "replied" | "interested" | "meetingBooked" | "won";
  label: string;
  count: number;
  pctOfEnrolled: Rate;
  pctOfPrevious: Rate;
}
export interface ProductRow {
  product: string | null;
  enrolled: number;
  contacted: number;
  replied: number;
  interested: number;
  meetings: number;
  replyRate: Rate;
  interestedRate: Rate;
}
export interface StepRow {
  channel: string;
  step: number;
  sent: number;
  replies: number;
  replyRate: Rate;
}
export interface TimeBucket {
  placed: number;
  answered: number;
  answerRate: Rate;
}
export interface MessageStats {
  sent: number;
  delivered: number;
  failed: number;
  deliveryRate: Rate;
  leadsMessaged: number;
  leadsReplied: number;
  replyRate: Rate;
}
export type OptOutChannel = "EMAIL" | "CALL" | "SMS" | "WHATSAPP";
export interface ResultsReport {
  range: { from: string; to: string; timezone: string; days: number };
  funnel: { stages: FunnelStage[]; note: string };
  channels: {
    email: { sent: number; autoReplies: number; tracked: number; opened: number; openRate: Rate; leadsEmailed: number; leadsReplied: number; replyRate: Rate };
    calls: { placed: number; answered: number; answerRate: Rate; averageSeconds: number | null; totalMinutes: number; outcomes: Record<string, number> };
    sms: MessageStats;
    whatsapp: MessageStats;
  };
  products: ProductRow[];
  steps: StepRow[];
  time: { byHour: Array<TimeBucket & { hour: number }>; byWeekday: Array<TimeBucket & { weekday: number }> };
  optOuts: Array<{ channel: OptOutChannel; contacted: number; optedOut: number; rate: Rate; threshold: number; warning: boolean }>;
  meetings: { booked: number; cancelled: number; bySource: Record<string, number>; bookedOnCalls: number };
  callTools: { total: number; succeeded: number; byTool: Array<{ tool: string; count: number; succeeded: number }>; followUps: number };
  cost: {
    estimate: true;
    currency: string;
    lines: Array<{ key: string; label: string; quantity: number | null; unit: string; price: number | null; amount: number | null }>;
    total: number | null;
    tokens: null;
    note: string;
  };
  timeSaved: { actions: number; breakdown: Array<{ key: string; label: string; count: number }> };
  /** D1 best time to call: data from the last `lookbackDays` up to now; `retries` are the missed-call retries in the range. */
  bestTime?: BestTime;
  /** D2 intro variants: the whole current test since it started (not the chosen range). */
  introTest?: IntroTestReport;
  /** D3 reply matching by thread: email replies in the range, and those linked by their thread headers from another address. */
  threadMatch?: ThreadMatch;
  /** D5 re-engagement in the range. */
  reengage?: ReengageReport;
  /** D4 questions the AI could not answer, in the range. */
  gaps?: GapsReport;
}

export interface ThreadMatch {
  enabled: boolean;
  emailReplies: number;
  byThread: number;
  leadsByThread: number;
}

export type IntroVariant = "A" | "B";

export interface IntroTestReport {
  enabled: boolean;
  testing: boolean;
  minimumSends: number;
  startedAt: string | null;
  winner: IntroVariant | null;
  pickedAt: string | null;
  variants: Array<{ variant: IntroVariant; text: string; sends: number; replied: number; replyRate: Rate; positive: number; positiveRate: Rate }>;
  ready: boolean;
  leader: IntroVariant | null;
  canPick: boolean;
}

/** The intro test as stored: the two versions and the switch (edited in Settings), and the version the owner picked. */
export interface IntroTestConfig {
  enabled: boolean;
  a: string;
  b: string;
  testId: string | null;
  startedAt: string | null;
  winner: IntroVariant | null;
  pickedAt: string | null;
  pickedByUserId: string | null;
}

export interface BestTime {
  enabled: boolean;
  minimumAnswered: number;
  minimumPerHour: number;
  lookbackDays: number;
  answeredCalls: number;
  placedCalls: number;
  ready: boolean;
  topHours: Array<TimeBucket & { hour: number }>;
  retries: { bestHour: number; alternate: number };
}

export interface ReportSettings {
  currency: string;
  prices: { email: number | null; callMinute: number | null; sms: number | null; whatsapp: number | null };
  warn: { email: number; message: number };
}

const unwrap = (response: any) => response.data?.data || response.data;

export const reportsApi = {
  async results(range: { from?: string; to?: string; days?: number } = {}): Promise<ResultsReport> {
    return unwrap(await api.get("/ai-rep/reports/results", { params: range }));
  },
  async settings(): Promise<ReportSettings> {
    return unwrap(await api.get("/ai-rep/reports/settings")).settings;
  },
  async saveSettings(settings: ReportSettings): Promise<ReportSettings> {
    return unwrap(await api.put("/ai-rep/reports/settings", settings)).settings;
  },
  async introTest(): Promise<IntroTestConfig> {
    return unwrap(await api.get("/ai-rep/intro-test")).introTest;
  },
  async saveIntroTest(input: { enabled: boolean; a: string; b: string }): Promise<IntroTestConfig> {
    return unwrap(await api.put("/ai-rep/intro-test", input)).introTest;
  },
  async pickIntroWinner(variant: IntroVariant | null): Promise<IntroTestConfig> {
    return unwrap(await api.post("/ai-rep/intro-test/winner", { variant })).introTest;
  },
};
