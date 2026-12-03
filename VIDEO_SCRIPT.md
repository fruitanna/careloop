# Demo video script — CareLoop (target: 1 minute 55 seconds, hard limit 2:00)

Rules from the challenge: the video must show the project **running in a
browser**. It “should” include the entrant explaining — AI narration is
not prohibited. The narration below is written for text-to-speech: short
sentences, no abbreviations, numbers spelled the way they should be
spoken. Total narration ≈ 270 words ≈ 1:50 at a natural TTS pace.

**Before recording:** open the live site fresh (demo state resets on
reload), browser at 100% zoom, window ~1280×800. Do the whole flow once
as rehearsal so every click is confident. All clicks below are on the
real page; nothing is mocked.

---

| Time | Shot (what the screen shows) | Narration (TTS) |
| --- | --- | --- |
| 0:00–0:12 | Hero section, then slow scroll over the care dashboard: medicines table, appointments, care plan. | “This is CareLoop, a family care desk that runs on the Open Agentic Web. It keeps one parent's medicines, appointments, shopping and care tasks in one calm place.” |
| 0:12–0:26 | Click the chip “How is Margaret doing?” The coordinator answers with the week-at-a-glance summary. | “A small network of agents does the work. The care coordinator reads the live page and reports what needs attention this week.” |
| 0:26–0:50 | Click “Is ibuprofen safe with her medicines?” Pause on the **consent card** (highlight it), click “Allow once”. The answer appears with two sections: CareLoop's check and the independent check. | “Ask whether a new medicine is safe, and the medication agent checks CareLoop's own table first. Then it asks permission — this card shows exactly what will be sent — and gets a second opinion from RxGuard Commons, an independent safety network on another website. Only medicine names are sent. Never her personal details.” |
| 0:50–1:10 | Click “Request a metformin refill”. The **confirmation dialog** appears; pause a beat; click “Yes, request refill”. Answer confirms; scroll to the medicines table showing the refill. | “Refills and bookings are irreversible, so they always ask first. This dialog shows the exact medicine, pharmacy and reference before anything happens. Declining changes nothing.” |
| 1:10–1:30 | Click “Book a blood test next week”. Slot list appears. Type “The first one, please.” Confirm the booking dialog. Answer shows “Booked”, then type “Yes please” to add the ride; care plan card updates. | “Booking works the same way. The schedule agent offers real diary slots, books the one you pick after you confirm, and offers to put a ride on the family care plan.” |
| 1:30–1:44 | Open “Agents working for you” under the chat (activity + contacted origins visible). Then open the “AI model settings” panel briefly. Then click the header badge to show `agent-manifest.json` for two seconds. | “Everything is observable: which agents ran, which origins were contacted. And it needs no setup — a built-in planner runs the agents locally. Add your own provider key, and the same network runs on a real model. Your key never leaves your browser.” |
| 1:44–1:55 | Back to the hero. End on the CareLoop name and tagline. | “CareLoop: published as data, run in the browser, careful with what matters — and callable by the other agents on the open agentic web.” |

---

## Production notes

- Record the browser with any screen recorder at 1080p; keep the mouse
  movements slow and deliberate; trim dead air between click and answer
  (answers are fast — the demo planner is local).
- Generate the narration with any TTS voice; lay it over the recording
  aligned to the time column; add light captions of the narration text
  (helps judges watch muted).
- If a take runs long, the safest trims are the dashboard scroll in shot
  1 (to 8 s) and the settings glance in shot 6 (cut the manifest view to
  1 s). Do not cut the consent card or the confirmation dialog — they
  are the product's safety story.
- Upload as unlisted/public per Devpost's video field; paste the link
  into the submission (see SUBMISSION_CHECKLIST.md).
