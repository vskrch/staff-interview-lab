# Reuse map

Every file of the upstream base (loadout @ `01500804e586c80ec604d3456a73ddc27d0504b0`) under
`app/`, `components/`, `lib/` and `utils/`, with its decision and the ticket that acts on it.
Decisions: **retain** (kept as is), **refactor** (kept, changed), **replace** (rewritten for
the same purpose), **delete** (removed). Reasons cite the SPEC section that decides it.

## `app/`

| Upstream file | Symbols | Decision | Reason | Ticket |
|---|---|---|---|---|
| `app/api/realtime/route.ts` | `POST` (browser-key realtime session) | delete | The browser never holds a long-lived key (SPEC §11); T13a mints ephemeral transcription secrets instead | T3, T13a |
| `app/api/realtime/__tests__/route.test.ts` | route tests | delete | Asserts the removed browser-key and `NEXT_PUBLIC_` behavior (TD-2) | T3 |
| `app/favicon.ico` | icon | retain | Static asset; no remote fetch | T1 |
| `app/globals.css` | theme tokens | refactor | Telemetry-free build; Tailwind 4 theme kept | T1 |
| `app/interview/ExcalidrawWrapper.tsx` | `ExcalidrawWrapper` | replace | `/interview/[id]` owns the canvas; fonts must be served locally (SPEC §11) | T8, T9 |
| `app/interview/page.tsx` | voice agent + timer + chat page | replace | The old flow used a browser key and a 30-minute cap (SPEC §9, §14) | T8 |
| `app/layout.tsx` | `RootLayout`, metadata | refactor | Removed `@vercel/analytics`, `@vercel/speed-insights` and `next/font/google` | T1 |
| `app/page.tsx` | landing page | replace | `/` is the setup screen (SPEC §14); the base page embedded a remote YouTube iframe | T1, T8 |
| `app/session-end/page.tsx` | completion card | delete | No fake completion screen; the debrief is `/sessions/[id]` | T8 |
| `app/summary/page.tsx` | `SummaryPage` | delete | Fake scores are replaced by the validated debrief | T8 |
| `app/summary/InterviewFeedback.tsx` | feedback component | delete | Same | T8 |

## `components/`

| Upstream file | Symbols | Decision | Reason | Ticket |
|---|---|---|---|---|
| `components/stopwatch.tsx` | `Stopwatch` | retain | Used by the timer and its test | T8 |
| `components/ui/alert-dialog.tsx` | alert dialog primitives | retain | Reused for End/Delete confirmation | T8 |
| `components/ui/alert.tsx` | `Alert` | retain | Banners (voice fallback, pricing) | T8, T13a |
| `components/ui/badge.tsx` | `Badge` | retain | Mock badge, status, level | T8 |
| `components/ui/button.tsx` | `Button` | retain | All controls | T8 |
| `components/ui/card.tsx` | `Card` | retain | Setup and debrief layouts | T8 |
| `components/ui/input.tsx` | `Input` | retain | Candidate text input | T8 |
| `components/ui/progress.tsx` | `Progress` | retain | Budget display | T12 |
| `components/ui/sonner.tsx` | `Toaster` wrapper | retain | Error toasts | T8 |
| `components/__tests__/stopwatch.test.tsx` | timer tests | retain | Still valid under the new page | T8 |
| `components/__tests__/session-end.test.tsx` | session-end tests | delete | The page is deleted | T8 |
| `components/__tests__/landing-page.test.tsx` | landing page tests | delete | The page is replaced and its GitHub/YouTube links violate §11 | T1 |

## `lib/`

| Upstream file | Symbols | Decision | Reason | Ticket |
|---|---|---|---|---|
| `lib/env.ts` | `getBaseUrl` | replace | Replaced by the zod env schema (SPEC §12) and the local-only assumptions | T3 |
| `lib/utils.ts` | `cn` | retain | Used by every UI primitive; test kept | T1 |
| `lib/__tests__/env.test.ts` | `getBaseUrl` tests | replace | Rewritten for the env schema | T3 |
| `lib/__tests__/utils.test.ts` | `cn` tests | refactor | One assertion used dead `false &&`, which strict lint rejects | T2 |

## `utils/`

| Upstream file | Symbols | Decision | Reason | Ticket |
|---|---|---|---|---|
| `utils/voice-agent/voice-agent.ts` | `initVoiceAgent` (30-min cap, 8-min rotation, browser key) | delete | Replaced by the SPEC §9 Ears/Mouth; carried a critical advisory via `@openai/agents` | T8, T13a |
| `utils/voice-agent/prompt.ts` | interviewer prompt text | delete | Prompt content moves to `content/prompts/interviewer.md`, loaded at runtime | T6 |
| `utils/voice-agent/__tests__/voice-agent.test.ts` | agent tests | delete | Asserts the removed browser-key behavior | T8 |
| `utils/zustand/store.ts` | diagram store | replace | Client state is a projection of server state (SPEC §5); Excalidraw state lives in the page | T5, T9 |
| `utils/zustand/__tests__/store.test.ts` | store tests | delete | The store it tests is gone | T5 |

## New files that replace upstream behavior

`lib/interview/` (policy, fold, ledger, graph, context, validator, evaluator, budget, engine),
`lib/providers/` (OpenAI text adapter and the mock brain), `lib/api/` (route helpers), and
`app/api/sessions/**` did not exist upstream; they implement SPEC §3–§8 and §13.
