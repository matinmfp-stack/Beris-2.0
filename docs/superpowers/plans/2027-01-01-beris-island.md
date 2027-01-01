# Beris living island, steps 1 and 2: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the capsule in the header with the approved living island: real spring motion, one thing at a time, every message of the app, in light and dark.

**Architecture:** Real app signals become `CapsuleEvent`s (pure), one pure function ranks them and decides whose turn it is, one pure function says how the winner reads, and a small imperative stage draws body, drops and text in one animation frame loop. React owns content and state; the stage owns motion.

**Tech Stack:** React 19, TypeScript, plain CSS, vitest 5 + Testing Library. No new dependency.

**Spec:** `docs/superpowers/specs/2027-01-01-beris-island-design.md` (approved 2027-01-01) and its prototype `2027-01-01-beris-island/prototype.dc.html`. Spec §9 steps 3 to 6 get their own plans after this one.

## Global constraints

- Money is integer rial and comes from the engine or server; nothing in the island computes or invents a figure, a percentage or a sound wave.
- The island posts nothing. «برگردان» calls the existing reversal; nothing is deleted.
- Permissions fail closed: an event without `permission`, or whose permission the server did not grant, is not shown.
- Bar 36 px, open 380 px (phone: viewport − 24), corner `min(height / 2, 38)`, buttons 44 px, hit area 44 px. Colours `#2DD4BF`, `#FBBF24`, `#FF7A72`, white, on black.
- Springs: the table in spec §6, as `m = 1, k = (2π/d)², c = 4π(1−b)/d`.
- No endless motion at rest: the frame loop stops. Reduced motion: sizes change at once.
- Persian right-to-left and English left-to-right both work. Persian copy is short and plain; no greeting, no name, no joke.
- Storage keys of timer, calendar and preferences stay as they are, one per business and user.
- Write the test first and watch it fail. Browser check light and dark at 1280 and 390.

## Added by the owner on 2027-01-01, after the spec

- **Dark screens.** The body stays black, so on a dark page the rim is what shows it: its contrast with the page must be at least 3:1 (`#050508`), measured.
- **Mouse.** Passing over the island does not open it. Resting on it for 260 ms opens it, leaving closes it after 220 ms, a click keeps it open. Only a real mouse, only after the pointer itself moved, and it can be switched off in «تنظیم».
- **Drops.** More than one running job may leave the body: up to two drops on wide screens, one on a phone. Each leaves on a neck; the group stays centred.

## Decisions this plan makes

- `capsuleReducer` and its snapshot are removed, not wired: choosing from the set of current events makes the queue it kept unnecessary. Its rules (never interrupt typing or listening, one alert at a time, two background jobs) become tests of the chooser. One state machine, as the spec asks.
- A message that does not fit one line opens by itself, so nothing the app says is cut (that was finding 8 of `CLAUDE_MEMORY.md`). Not while the person is typing.
- «N کار منتظر شما» (state 23) is told once a day and again when the number rises for a reason that is not the person's own save.
- The party of a reminder, the switches for cheques and stock, and «کمتر نشان بدهم؟» come with step 4, when there are dues to apply them to. The seal and its one pulse of light come with step 5.
- Messages are held by the island, not by the 6 s timer of `App.tsx`: one that arrives while the person is writing in the calendar is shown afterwards instead of being lost.

## Review focus

1. Two messages in a row, or the same sentence twice: the last one is shown, and an old failure does not come back after a later success.
2. The person switches business or user while a timer, a message or the calendar is open: nothing of the first is shown or saved under the second.
3. The header slot changes at 768 px (turning a tablet) while the island is open: it moves, keeps working, and no frame loop stays behind.
4. Time jumps: the laptop slept through the end of the timer, or the page was loaded after it. The end is announced once, not lost and not repeated.
5. Storage is unavailable or holds rubbish: the island still works.

---

### Task 1: Motion core

**Files:** Create `src/components/island/islandPhysics.ts`; Test `src/components/island/__tests__/islandPhysics.test.ts`

**Produces:**
- `class Spring { x; v; t; constructor(x: number, d?: number, b?: number); to(target: number, d?: number, b?: number): this; set(x: number): void; step(h: number): void; rest(): boolean }`
- `advance(springs: Spring[], dt: number): boolean` (substeps ≤ 2.1 ms, `dt` capped at 34 ms, true when all rest)
- `ISLAND_SPRINGS: Record<'openWidth'|'openHeight'|'closeWidth'|'closeHeight'|'moveWidth'|'moveHeight'|'dropOut'|'dropIn'|'textIn'|'textOut'|'bodyIn'|'sign'|'press'|'release', readonly [d: number, b: number]>`
- `silhouette(w: Spring, h: Spring): { width; height; radius; openness }`, `bodyPath(x, y, w, h, r): string`, `neckPath(x1, r1, x2, r2, y): string`, `clamp`, `mix`, `BAR`, `RMAX`, `PAD`, `WIDE`, `COMPACT_MAX`

- [ ] Test: every row of the spec §6 table reaches 99 % within ±15 ms of its figure and overshoots by its figure ±0.3 points; a spring stops exactly on its target with `v === 0`; redirecting mid-way keeps `v`; a 34 ms frame and two 17 ms frames agree within 0.5 px; `silhouette` at rest returns exactly width, height and `min(h/2, 38)`; `bodyPath` stays inside its box and closes; `neckPath` is empty at 7 px gap or more.
- [ ] Watch it fail, implement, pass, commit.

### Task 2: The dot

**Files:** Create `src/components/island/nuqta.ts`; Test `__tests__/nuqta.test.ts`

**Produces:** `SignName` (13 names of the spec appendix), `IslandTone = 'teal'|'white'|'amber'|'red'`, `TONES`, `signPieces(name, t, levels): Piece[]`, `inkPath(pieces): string`, `isAlive(name): boolean`, `class Nuqta { set({ sign, tone, part, glow }); aim(t, levels); springs; path(); colour(); ring(); glow(); pop() }`

- [ ] Test: each sign is five pieces inside the 22 px frame; `dot` is one diamond; only wave, think and read change with time; `wave` heights follow the levels given and are equal at silence; `inkPath` rotates a piece about its own centre; changing sign keeps the piece velocities.
- [ ] Watch it fail, implement, pass, commit.

### Task 3: Whose turn it is

**Files:** Modify `src/components/os/capsuleTypes.ts`, `src/components/island/activityPresentation.ts`, `__tests__/activityPresentation.test.ts`; Delete `src/components/__tests__/live_capsule_state.test.ts` (its action-filter test moves to `activityPresentation.test.ts`)

**Produces:**
- `CapsuleEvent` gains `face?: IslandFaceId; tier?: 0|1|2|3|4|5; own?: boolean; permission?: string; signature?: string; tone?: 'success'|'error'|'info'`, and `SELF = 'self'` for what concerns only this person on this device
- `tierOf(event)`, `levelOf(event): 1|2|3`, `mayShowEvent(event, granted)`
- `selectCapsulePresentation(events, context, { hiddenKinds, presence, granted }): CapsuleEvent[]` ranked by tier, own, newest, id
- `chooseIslandTurn({ events, busy, shown, seen, arrivedAt, front, maxDrops, nowMs }): { primary, drops, waiting, recheckInMs }`

- [ ] Test, one per rule of spec §3: order of tiers; own before others; fail closed with no permission, unknown permission and no permission set; audience; presence 0/1/2; typing lets only tier 0 and 1 in; recording lets only tier 0 in; what was already shown may come back while typing; `waiting` names the event that is held; 1.2 s minimum stay except tiers 0 and 1; an unasked-for event settles 350 ms first; drops only from tier 3 and never more than `maxDrops`; `front` wins.
- [ ] Watch it fail, implement, pass, commit.

### Task 4: Signals and words

**Files:** Create `src/components/island/islandSignals.ts`, `src/components/island/islandFace.ts`; Modify `pageContext.ts` (add `isPageNews(fact)`), `islandModel.ts` (`messageTone` stays the fallback); Test `__tests__/islandSignals.test.ts`, `__tests__/islandFace.test.ts`

**Produces:**
- `buildIslandEvents(signals: IslandSignals): CapsuleEvent[]` for voice, assistant, message, timer, timer end, reminder, offline or queue, page news, waiting work, plus the events the app passes in
- `islandFace(subject, ctx): IslandFace { title; trail?; sign; tone; part?; glow?; undo?; label; body }`, `restFace(ctx)`, `panelFace(panel, ctx)`; `body` is `figure | timer | presets | tools | calendar | customize`, and a figure carries actions by id

- [ ] Test: states 1, 2, 3, 6, 7, 13, 14, 15, 18, 20, 22, 23 read as in the spec table in Persian and have an English text; private or unaddressed events show only their kind; a failure is red and keeps its whole text; a saved draft offers no «برگردان»; «۰ کالا رو به اتمام» is not news; cancel actions appear only when the handler exists.
- [ ] Watch it fail, implement, pass, commit.

### Task 5: Memory of the island

**Files:** Create `src/components/island/useIslandMemory.ts` (`useIslandTimer`, `useIslandPlans`, `useIslandPrefs`, `useIslandSeen`), `useIslandBusy.ts`; Test `__tests__/useIslandMemory.test.tsx`

**Produces:** `useIslandTimer(businessId, userId): { timer, remaining, ended, start(seconds), add(seconds), toggle(), stop() }`; `useIslandPlans(businessId, userId): { plans, add(title, dateKey, time?), toggle(id), remove(id), snooze(id, minutes) }`; `useIslandPrefs(...): { presence, hover, hiddenKinds, set }`; `useIslandSeen(...)`; `useIslandBusy(commandBusy): boolean` (true while a text field outside the island has the caret, false from a submit until the next keystroke); `parsePlanInput(text): { title, time? }`

- [ ] Test: isolation by business and user in both directions; an ended timer is announced once after a sleep or a reload and dropped silently after 12 hours; pause, resume, +5 minutes; snooze past midnight lands on the next day; old stored preferences still read; rubbish in storage; storage that throws; Persian digits in `۱۶:۳۰ تماس`.
- [ ] Watch it fail, implement, pass, commit.

### Task 6: The stage and the island

**Files:** Create `src/components/island/islandStage.ts`, `BerisIslandLive.tsx`, `views/IslandBody.tsx`, `views/IslandCalendar.tsx`, `views/IslandCustomize.tsx`, `island-live.css`; Delete `BerisActivityCapsule.tsx`, `activity-capsule.css`, its test, and the unused parts of `islandCompanion.ts`; Modify `OsShellLayout.tsx`, `slotIds.ts`; Test `__tests__/BerisIslandLive.test.tsx`, `__tests__/islandStage.test.ts`, `ux_refinement.test.tsx`, `beris_island.test.tsx`

**Produces:** `class IslandStage { constructor(parts, options); aim(next): { overflows: boolean }; press/drag handlers; destroy() }`, `gestureOutcome(g): 'tap'|'open'|'close'|'dismiss'|'stay'`, `<BerisIslandLive …/>`

- [ ] Test the stage with a hand-driven clock: it stops asking for frames at rest; opening and closing three times 90 ms apart never moves an edge more than 40 px in one frame; the last frame is exactly the target; reduced motion arrives in one frame; `destroy` cancels the frame.
- [ ] Test the component: each behaviour the old tests covered (whole message with its tone, redaction, audience, permitted actions, record target, timer start, pause, end and isolation, mobile slot, offline, rest) plus review focus 1 to 3, opening by click, Enter, Escape, outside press, resting mouse, and not by a passing mouse; focus returns to the bar.
- [ ] Watch them fail, implement, pass, commit.

### Task 7: The app says what it knows

**Files:** Modify `src/App.tsx`, `src/components/OsShellLayout.tsx`, `src/components/os/AiInlineConversationPanel.tsx`; Create `src/lib/voiceLevel.ts`; Test `src/lib/__tests__/voiceLevel.test.ts`, `src/components/__tests__/app_island_signals.test.tsx`

**Produces:** toast `{ id, message, tone?, undoInvoiceId?, posted? }`; `showFailure(err, fallback)`; `onCancelVoice`, `onCancelCommand`, `voiceLevels`; `createVoiceMeter(stream): { read(into: number[]): void; close(): void } | null`

- [ ] Test: a refusal without the word «خطا» is red in the island; cancelling a recording sends nothing; cancelling the assistant drops its late answer and frees the dock; the scan and policy events carry permission and audience; a saved draft has no undo.
- [ ] Watch them fail, implement, pass, commit.

### Task 8: See it, measure it, write it down

- [ ] Full suite, `npx tsc --noEmit`, `npm run build`.
- [ ] Real app in a browser at 1280 and 390, light and dark, Persian and English: every state of this plan; frame trace of open, close and drop; rim contrast ≥ 3:1 on dark; zero frames at rest; the resting mouse is not in the way of the header buttons.
- [ ] Fresh reviewer over the branch; fix what holds.
- [ ] Update the spec (status, deviations), `docs/CLAUDE_MEMORY.md`; commit; push the work branch.
