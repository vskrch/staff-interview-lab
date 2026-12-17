"use client";

/** Browser-side API helpers. The clientId lives for the tab's session only. */

const CLIENT_KEY = "interview-lab-client-id";

export function getClientId(): string {
  if (typeof window === "undefined") return "";
  const existing = window.sessionStorage.getItem(CLIENT_KEY);
  if (existing) return existing;
  const id = crypto.randomUUID();
  window.sessionStorage.setItem(CLIENT_KEY, id);
  return id;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type"))
    headers.set("content-type", "application/json");
  const response = await fetch(path, {
    ...init,
    headers,
    cache: "no-store",
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const body = text === "" ? {} : (JSON.parse(text) as unknown);
  if (!response.ok) {
    const record = body as { error?: string; message?: string };
    throw new ApiError(
      response.status,
      record.error ?? "error",
      record.message ?? `Request failed with ${String(response.status)}`,
    );
  }
  return body as T;
}

export interface PublicCardView {
  id: string;
  title: string;
  prompt: string;
  levels: string[];
}

export interface SessionView {
  state: {
    sessionId: string;
    config: {
      cardId: string;
      level: string;
      mode: string;
      focus?: string;
      input: string;
      durationMin: number;
    };
    status: "active" | "paused" | "ended";
    phase: string;
    activeElapsedMs: number;
    version: number;
    lastEventAt: string;
    endedReason: string | null;
    assessment: AssessmentView | null;
    spendUsd: number;
    hintCount: number;
    latestScene: unknown[] | null;
    latestClientSeq: number;
    graph: {
      nodes: { id: string; label: string | null }[];
      edges: { from: string; to: string }[];
    } | null;
  };
  events: LedgerEvent[];
  providerMode?: "live" | "mock";
}

export interface LedgerEvent {
  v: number;
  eventId: string;
  sessionId: string;
  sequence: number;
  serverTime: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface AssessmentView {
  dimensions: {
    dimensionId: string;
    score: number | null;
    evidence: {
      eventId: string;
      quote?: string;
      node?: string;
      edge?: { from: string; to: string };
    }[];
    rationale: string;
    drill: string;
  }[];
  contradictions: { eventIds: string[]; repaired: boolean }[];
  summary: string;
  coveragePct: number;
  overall: number | null;
  droppedCount: number;
  rubricVersion: string;
  calibrated: boolean;
  model: string;
}

export async function createSession(input: {
  cardId: string;
  level: string;
  durationMin: number;
  input: "text" | "voice";
  mode?: string;
  focus?: string;
}): Promise<{ sessionId: string; publicCard: PublicCardView }> {
  return request("/api/sessions", {
    method: "POST",
    body: JSON.stringify({ ...input, clientId: getClientId() }),
  });
}

export async function fetchSession(id: string): Promise<SessionView> {
  return request(`/api/sessions/${id}?clientId=${getClientId()}`);
}

export async function appendEvent(
  id: string,
  event: {
    eventId: string;
    expectedVersion: number;
    type: string;
    payload: unknown;
  },
): Promise<{ event: LedgerEvent }> {
  return request(`/api/sessions/${id}/events`, {
    method: "POST",
    body: JSON.stringify({ ...event, clientId: getClientId() }),
  });
}

export async function runTurn(
  id: string,
  flags: {
    candidateSpeaking?: boolean;
    interviewerSpeaking?: boolean;
    explicitRequest?: boolean;
  } = {},
): Promise<{
  gate: string;
  interviewerTurn: LedgerEvent | null;
  ended: boolean;
}> {
  return request(`/api/sessions/${id}/turn`, {
    method: "POST",
    body: JSON.stringify({ ...flags, clientId: getClientId() }),
  });
}

export async function fetchBudget(): Promise<{
  dailyBudgetUsd: number;
  dailySpendUsd: number;
  availableUsd: number;
  sessionBudgetUsd: number;
  providerMode: "live" | "mock";
  voiceAvailable: boolean;
  voiceUnavailableReason: string | null;
  stalePrices: { model: string; checked: string; ageDays: number }[];
}> {
  return request("/api/budget");
}

export interface VoiceTokenView {
  mode: "live" | "mock";
  token: string | null;
  expiresAt: string | null;
  model: string;
  keywords: string[];
}

export async function voiceToken(id: string): Promise<VoiceTokenView> {
  return request(`/api/sessions/${id}/voice-token`, {
    method: "POST",
    body: JSON.stringify({ clientId: getClientId() }),
  });
}

export async function deleteSession(id: string): Promise<void> {
  await request(`/api/sessions/${id}?clientId=${getClientId()}`, {
    method: "DELETE",
  });
}

export async function requestHint(
  id: string,
  eventId: string,
): Promise<{ event: LedgerEvent; stored: boolean }> {
  return request(`/api/sessions/${id}/hint`, {
    method: "POST",
    body: JSON.stringify({ eventId, clientId: getClientId() }),
  });
}

export async function runAssessment(
  id: string,
): Promise<{ assessment: AssessmentView }> {
  return request(`/api/sessions/${id}/assessment`, {
    method: "POST",
    body: JSON.stringify({ clientId: getClientId() }),
  });
}

export async function listSessions(): Promise<{
  sessions: {
    id: string;
    cardTitle: string;
    level: string;
    date: string;
    status: string;
    overall: number | null;
  }[];
}> {
  return request("/api/sessions");
}
