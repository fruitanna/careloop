// The built-in local planner: a deterministic model that runs the same
// agent networks with no key and no data leaving the browser.
//
// It implements the same interface as the LLM client - given an agent, its
// messages and its tools, it returns either tool calls or a final answer -
// so the engine's loop, validation, consent cards, confirmation dialogs and
// receipts are identical in both modes. Only the "brain" differs: these
// policies read the conversation and the tool results so far, and follow
// the network's own delegation pattern. For networks this site does not
// know, a generic policy routes the request to the best-matching internal
// agent or shared read the network offers, and returns what it says.
//
// The planner exists so a judge (or any visitor) can run the whole demo
// with zero setup. It is honest about what it is: the settings panel names
// it, and networks it cannot route get a plain explanation, never a
// made-up answer.

const KNOWN_DRUGS = [
  "ibuprofen", "aspirin", "paracetamol", "acetaminophen", "advil", "tylenol",
  "grapefruit", "alcohol", "codeine", "omeprazole", "warfarin", "levothyroxine",
  "lisinopril", "metformin", "atorvastatin", "vitamin d3", "calcium",
];

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return String(messages[i].content || "");
  }
  return "";
}

function firstUserText(messages) {
  const user = messages.find((m) => m.role === "user");
  return user ? String(user.content || "") : "";
}

// Tool results in this invocation, as {name, receipt|text} in order. Agent
// results arrive as plain text; action results as JSON receipts.
function toolResults(messages) {
  const byId = new Map();
  for (const message of messages) {
    for (const call of message.tool_calls || []) {
      let args = null;
      try { args = JSON.parse(call.function?.arguments || "null"); } catch { /* not JSON */ }
      byId.set(call.id, { name: call.function?.name, args });
    }
  }
  const out = [];
  for (const message of messages) {
    if (message.role !== "tool") continue;
    const call = byId.get(message.tool_call_id) || {};
    let parsed = null;
    try { parsed = JSON.parse(message.content); } catch { /* plain text */ }
    out.push({ name: call.name, args: call.args, receipt: parsed && typeof parsed === "object" && "status" in parsed ? parsed : null, text: parsed ? null : String(message.content || "") });
  }
  return out;
}

function resultsFor(results, toolName) {
  return results.filter((r) => r.name === toolName);
}

// Tool results produced in the current turn only (after the visitor's
// latest message). The front agent's history keeps earlier turns' results,
// and acting on a stale one would replay an old answer.
function turnToolResults(messages) {
  let lastUser = -1;
  messages.forEach((m, i) => { if (m.role === "user") lastUser = i; });
  return toolResults(messages.slice(lastUser + 1));
}

function stateFrom(results) {
  const reads = resultsFor(results, "website_get_care_state");
  const last = reads[reads.length - 1];
  return last?.receipt?.result || null;
}

function latestVersion(results, state) {
  let version = state?.version ?? null;
  for (const r of results) {
    if (r.receipt?.result?.version) version = r.receipt.result.version;
  }
  return version;
}

function findDrug(text) {
  const lower = ` ${String(text).toLowerCase()} `;
  return KNOWN_DRUGS.find((d) => lower.includes(` ${d}`) || lower.includes(`${d} `) || lower.includes(`${d},`) || lower.includes(`${d}.`) || lower.includes(`${d}?`)) || null;
}

function prettyDrug(name) {
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : name;
}

const SERVICE_WORDS = [
  { id: "gp-check-up", words: ["gp", "doctor", "check-up", "checkup", "check up"] },
  { id: "blood-test", words: ["blood test", "bloodwork", "blood"] },
  { id: "physiotherapy", words: ["physio", "physiotherapy", "physical therapy"] },
  { id: "diabetes-review", words: ["diabetes"] },
];

function findService(text) {
  const lower = String(text).toLowerCase();
  return SERVICE_WORDS.find((s) => s.words.some((w) => lower.includes(w)))?.id || "gp-check-up";
}

const SERVICE_NAMES = {
  "gp-check-up": "GP check-up",
  "blood-test": "Blood test",
  physiotherapy: "Physiotherapy",
  "diabetes-review": "Diabetes review",
};

// --- care_coordinator ---

function coordinator({ messages, tools }) {
  const results = turnToolResults(messages);
  const ask = lastUserText(messages);
  const lower = ask.toLowerCase();

  // A specialist has answered in this turn: relay its answer.
  const specialistNames = ["medication_agent", "schedule_agent", "errands_agent"];
  const specialistResult = [...results].reverse().find((r) => specialistNames.includes(r.name));
  if (specialistResult?.text) {
    return { text: specialistResult.text };
  }

  const has = (name) => tools.some((t) => t.name === name);
  const delegate = (agent, request) => ({ toolCalls: [{ name: agent, args: { request } }] });

  // An explicit date and time in the visitor's own words wins over the
  // fuzzy slot-list match below: "Book 2026-12-05 08:00" must book Dec 5,
  // not the first 08:00 slot on the offered list (which was Dec 4). The
  // service comes from the slot being picked when it is on the offered
  // list, else from the most recently offered slots - the bare message
  // names no service, so guessing the default (GP check-up) books the
  // wrong clinic diary.
  const explicitSlot = /(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})/.exec(ask);
  if (explicitSlot && has("schedule_agent")) {
    const picked = findPickedSlot(messages, ask);
    const serviceName = picked?.serviceName || lastOfferedService(messages) || SERVICE_NAMES[findService(ask)] || "appointment";
    return delegate("schedule_agent", `Book the ${serviceName} on ${explicitSlot[1]} at ${explicitSlot[2].padStart(5, "0")}. The visitor picked this slot.`);
  }

  // A picked slot: the ask names a time and follows an offered list, or the
  // visitor answers a booking question with "yes" after a booking.
  const slotMatch = findPickedSlot(messages, ask);
  if (slotMatch && has("schedule_agent")) {
    return delegate("schedule_agent", `Book the ${slotMatch.serviceName} on ${slotMatch.date} at ${slotMatch.time}. The visitor picked this slot.`);
  }
  if (/^(yes|please do|go ahead|sure)\b/.test(lower.trim())) {
    const booking = findLastBooking(messages);
    if (booking && has("website_add_plan_task")) {
      const already = resultsFor(results, "website_add_plan_task").length > 0;
      if (!already) {
        return { toolCalls: [{ name: "website_add_plan_task", args: {
          title: `Ride to Riverside Clinic for the ${booking.service}`,
          date: booking.date, time: booking.time, owner: "Tom",
        } }] };
      }
      return { text: `Done - the ride is on the care plan for ${booking.datePretty} at ${booking.time}, down to Tom. Anything else for this week?` };
    }
  }

  const drug = findDrug(ask);
  if (drug && /(can she|can margaret|could she|safe|take|eat|drink|interact|with her|painkiller|hurt)/.test(lower) && has("medication_agent")) {
    return delegate("medication_agent", `Check whether Margaret can take ${drug} with her current medicines, including an independent check.`);
  }
  if (/(refill|prescription|running low on (her )?(medicines|medication|tablets)|tablets left)/.test(lower) && has("medication_agent")) {
    return delegate("medication_agent", ask);
  }
  // Out-of-scope requests are refused before any booking-shaped wording
  // can route them to the schedule agent ("book a flight" is not an
  // appointment).
  if (/(flight|hotel|pizza|takeaway|taxi|train ticket|weather|book her a)/.test(lower)) {
    const state = stateFrom(results);
    if (!state && has("website_get_care_state")) return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
    return { text: `I can't do that - CareLoop only coordinates Margaret's care week on this page. It cannot ${state?.facts?.cannotDo?.[0]?.toLowerCase() || "book travel"}, and it never orders, pays or contacts anyone outside the page.\n\nWhat I can do: sort medication refills, find and book clinic appointments, check a new medicine against her current list (with an independent second check), build the shopping list, and keep the family care plan. Try one of the sample questions to see it work.` };
  }
  if (/(book|appointment|check-up|checkup|blood test|physio|diabetes|see (the )?(doctor|gp)|slot)/.test(lower) && has("schedule_agent")) {
    return delegate("schedule_agent", ask);
  }
  if (/(shopping|grocer|errand|running low|stock|supplies|list for the week)/.test(lower) && has("errands_agent")) {
    return delegate("errands_agent", ask);
  }
  if (/(what needs attention|this week|summary|what('s| is) on|how is (she|margaret)|overview|status)/.test(lower) || !ask.trim()) {
    const state = stateFrom(results);
    if (!state && has("website_get_care_state")) return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
    if (state) return { text: overviewText(state) };
  }
  if (/(hi|hello|hey|help|what can you do)/.test(lower)) {
    return { text: "Hello - I coordinate Margaret's care week with three specialist agents. I can:\n- sort out medication refills that are running low\n- find and book clinic appointments at Riverside Clinic\n- check whether a new medicine clashes with her current list, with an independent second check from RxGuard Commons\n- build the week's shopping list and keep the family care plan\n\nTry: \"What needs attention for Margaret this week?\"" };
  }
  // Fall back to the overview: read the state, then answer from it.
  const state = stateFrom(results);
  if (!state && has("website_get_care_state")) return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
  if (state) return { text: `${overviewText(state)}\n\nIf you meant something specific - a refill, an appointment, a medicine check or the shopping list - tell me which and I'll hand it to the right specialist.` };
  return { text: "I can help with refills, appointments, medicine checks and the shopping list. Which would you like?" };
}

function overviewText(state) {
  const lines = [`Here is Margaret's week at a glance (${state.todayPretty}):`];
  const due = state.medications.filter((m) => m.refillDue);
  if (due.length) {
    lines.push(`\n**Medicines:** ${due.map((m) => `${m.name} runs out ${m.runsOutPretty} (${m.daysLeft} days left)`).join("; ")}. Say "sort out the refills" and the medication agent will request them - you confirm each one first.`);
  } else {
    lines.push("\n**Medicines:** nothing is due for a refill this week.");
  }
  const requested = state.medications.filter((m) => m.refill);
  for (const m of requested) lines.push(`- ${m.name}: refill already requested, ready ${m.refill.readyPretty} (reference ${m.refill.reference}).`);
  if (state.appointments.length) {
    lines.push(`\n**Appointments:**`);
    for (const a of state.appointments) lines.push(`- ${a.service} - ${a.datePretty} at ${a.time} with ${a.clinician} (reference ${a.reference})${a.ride ? `. ${a.ride}` : ""}`);
  }
  const low = state.stock.filter((s) => s.level !== "ok");
  if (low.length) lines.push(`\n**At home:** running low on ${low.map((s) => s.name.toLowerCase()).join(", ")}. The errands agent can build the shopping list.`);
  const open = state.planTasks.filter((t) => !t.done);
  if (open.length) {
    lines.push(`\n**Care plan:**`);
    for (const t of open) lines.push(`- ${t.datePretty}${t.time ? `, ${t.time}` : ""} - ${t.title} (${t.owner})`);
  }
  return lines.join("\n");
}

// Find the slot the visitor picked, from the numbered list a specialist
// offered earlier in the conversation (each line ends with [YYYY-MM-DD
// HH:MM]) and the visitor's reply ("the first one", "the 10:30 one", a
// weekday, ...).
function findPickedSlot(messages, ask) {
  const text = messages.map((m) => typeof m.content === "string" ? m.content : "").join("\n");
  const slotLines = [...text.matchAll(/(\d+)\.\s+([A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4}) at (\d{2}:\d{2}) - ([^\n[]+)\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})\]/g)];
  if (!slotLines.length) return null;
  const lower = ask.toLowerCase();
  // An explicit ISO date pins the slot: match the offered line with that
  // date (and time, when one is given). When the date is not on the
  // offered list, return null so the caller falls back to the most
  // recently offered service instead of guessing.
  const isoMatch = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?/.exec(lower);
  if (isoMatch) {
    const time = isoMatch[2]?.padStart(5, "0");
    const chosen = slotLines.find((s) => s[5] === isoMatch[1] && (!time || s[6] === time));
    if (chosen) return { date: chosen[5], time: chosen[6], serviceName: chosen[4].trim() };
    return null;
  }
  const byNumber = /(?:number|option|the)?\s*(first|second|third|fourth|fifth|1|2|3|4|5)(?:\s*one)?/.exec(lower);
  const timeMatch = /(\d{1,2}:\d{2})/.exec(lower);
  const weekdayMatch = /(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/.exec(lower);
  let chosen = null;
  // A weekday together with a time pins the day: "Thursday 08:00" must
  // not fall through to the first 08:00 slot on another day.
  if (timeMatch && weekdayMatch) {
    const day = weekdayMatch[1].slice(0, 3);
    const time = timeMatch[1].padStart(5, "0");
    chosen = slotLines.find((s) => s[3] === time && s[2].toLowerCase().startsWith(day));
  }
  if (!chosen && timeMatch) chosen = slotLines.find((s) => s[3] === timeMatch[1].padStart(5, "0"));
  if (!chosen && weekdayMatch) {
    const day = weekdayMatch[1].slice(0, 3);
    chosen = slotLines.find((s) => s[2].toLowerCase().startsWith(day));
  }
  if (!chosen && byNumber) {
    const words = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
    const n = words[byNumber[1]] || Number(byNumber[1]);
    chosen = slotLines.find((s) => Number(s[1]) === n);
  }
  if (!chosen && /(book|yes|that one|go ahead)/.test(lower) && slotLines.length === 1) chosen = slotLines[0];
  if (!chosen) return null;
  return { date: chosen[5], time: chosen[6], serviceName: chosen[4].trim() };
}

// The service of the most recently offered slot list, for messages that
// name a date but no service ("Book 2026-12-05 08:00" after a blood-test
// offer means a blood test, not the GP default).
function lastOfferedService(messages) {
  const text = messages.map((m) => typeof m.content === "string" ? m.content : "").join("\n");
  const slotLines = [...text.matchAll(/\d+\.\s+[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4} at \d{2}:\d{2} - ([^\n[]+)\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]/g)];
  if (!slotLines.length) return null;
  return slotLines[slotLines.length - 1][1].trim();
}

function findLastBooking(messages) {
  const text = messages.map((m) => typeof m.content === "string" ? m.content : "").join("\n");
  const matches = [...text.matchAll(/Booked: ([^,]+), ([A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4}) at (\d{2}:\d{2}) \(reference [A-Z]+-[A-Z0-9]+\)/g)];
  if (!matches.length) return null;
  const last = matches[matches.length - 1];
  const date = new Date(`${last[2]} 12:00`);
  const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return { service: last[1], datePretty: last[2], date: iso, time: last[3] };
}

// --- medication_agent ---

function medicationAgent({ messages, tools }) {
  const results = toolResults(messages);
  const request = firstUserText(messages);
  const has = (name) => tools.some((t) => t.name === name);
  const partnerTool = tools.find((t) => /^https?:\/\//.test(t.name) || t.partnerUrl);
  const state = stateFrom(results);

  const drug = findDrug(request);
  const isSafety = Boolean(drug) && /(can|take|safe|check|interact)/.test(request.toLowerCase());

  if (isSafety) {
    const checks = resultsFor(results, "website_check_medication_safety");
    if (!checks.length && has("website_check_medication_safety")) {
      return { toolCalls: [{ name: "website_check_medication_safety", args: { medication: drug } }] };
    }
    const local = checks[checks.length - 1]?.receipt?.result;
    if (partnerTool) {
      const partnerResults = resultsFor(results, partnerTool.name);
      if (!partnerResults.length && local) {
        const meds = (local.currentMedicines || []).join(", ");
        return { toolCalls: [{ name: partnerTool.name, args: { request: `Check interactions between ${drug} and ${meds}.` } }] };
      }
      const partner = partnerResults[partnerResults.length - 1];
      return { text: safetyReport(local, partner) };
    }
    return { text: safetyReport(local, null) };
  }

  // Refills. A request that names a medicine targets that medicine alone;
  // otherwise every due refill is worked through, one confirmation each.
  // Medicines already attempted in this invocation are tracked by the
  // arguments of the earlier calls, so a declined or refused request is
  // reported, never retried in a loop.
  if (!state && has("website_get_care_state")) {
    return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
  }
  if (state) {
    const refillResults = resultsFor(results, "website_request_refill");
    const version = latestVersion(results, state);
    const attempted = new Set(refillResults.map((r) => r.args?.medicationId).filter(Boolean));
    const named = state.medications.find((m) =>
      request.toLowerCase().includes(m.name.toLowerCase()) || request.toLowerCase().includes(m.id));
    // The pharmacy accepts a refill when a medicine runs out within 14
    // days (the same rule the request_refill check enforces); "due" on
    // the dashboard is the tighter proactive flag used when no medicine
    // is named.
    const refillable = (m) => !m.refill && m.daysLeft !== null && m.daysLeft <= 14;
    const targets = named
      ? (refillable(named) ? [named] : [])
      : state.medications.filter((m) => m.refillDue);
    const next = targets.find((m) => !attempted.has(m.id));
    if (next && has("website_request_refill")) {
      return { toolCalls: [{ name: "website_request_refill", args: { medicationId: next.id, expectedVersion: version } }] };
    }
    if (!refillResults.length) {
      if (named?.refill) {
        return { text: `A refill of ${named.name} was already requested (reference ${named.refill.reference}); it will be ready ${named.refill.readyPretty}.` };
      }
      if (named && !refillable(named)) {
        return { text: `${named.name} is not due for a refill: ${named.daysLeft} days of tablets left (runs out ${named.runsOutPretty}), and Hartley Pharmacy takes a request when a medicine runs out within 14 days.` };
      }
      if (!targets.length) {
        const soon = state.medications.filter((m) => m.daysLeft !== null).sort((a, b) => a.daysLeft - b.daysLeft)[0];
        return { text: `No refill is due right now. The closest is ${soon.name}, with ${soon.daysLeft} days left (runs out ${soon.runsOutPretty}); Hartley Pharmacy takes a request when a medicine runs out within 14 days.` };
      }
    }
    const lines = [];
    for (const r of refillResults) {
      // A receipt that is missing or has no result means the call errored
      // or its outcome is unknown - never report that as a success.
      if (r.receipt?.status === "cancelled") lines.push("One refill request was declined at the confirmation step, so nothing was sent for it.");
      else if (r.receipt?.status === "unknown") lines.push(`A refill request did not complete (${r.receipt.error || "unknown outcome"}). Nothing was sent - please check the page before trying again.`);
      else if (!r.receipt) lines.push(`A refill request could not be sent (${r.text || "the request failed"}). Nothing was sent - please check the page and try again.`);
      else if (r.receipt?.result?.ok) {
        const res = r.receipt.result;
        lines.push(`${res.medication}: refill requested from ${res.pharmacy}, ready ${res.readyPretty} (reference ${res.reference}).`);
      } else if (r.receipt?.result) lines.push(`${r.receipt.result.reason || "A refill was refused."}`);
    }
    return { text: lines.join("\n") || "I could not request a refill - the request did not go through and nothing was sent. Please check the page and try again." };
  }
  return { text: "I could not read the medication list, so I cannot check refills right now." };
}

// Partner replies that mean NO independent check was completed: a
// refusal, skip or error from the runtime, the peer planner's
// step-exhaustion fallback, its published-guidance fallback (its check
// tool never ran), or its self-introduction (its tools were unavailable
// to the planner). Only a real check result may carry the "Independent
// check" label; anything else is reported as no-answer, with the actual
// reply quoted as the reason instead of a generic "declined or skipped".
const PARTNER_NO_ANSWER = /^(The user declined|Skipped|Error from|I used up my steps|From my published guidance|I am \w+, part of|I could not)/;

function safetyReport(local, partnerResult) {
  if (!local) return "The local safety check did not run, so I have nothing reliable to report.";
  const lines = [`**CareLoop's own check of ${local.candidate}:** ${local.summary}`];
  for (const match of local.matches || []) {
    lines.push(`- With ${match.with} (${match.severity}): ${match.note}`);
  }
  if (partnerResult) {
    const text = partnerResult.text || (partnerResult.receipt ? JSON.stringify(partnerResult.receipt.result) : "");
    if (text && !PARTNER_NO_ANSWER.test(text)) {
      lines.push(`\n**Independent check from RxGuard Commons** (asked with your permission; it received only medicine names):\n${text}`);
    } else if (text) {
      const reason = text.replace(/\s+/g, " ").slice(0, 200);
      lines.push(`\nRxGuard Commons did not complete an independent check (${reason}), so this rests on CareLoop's check alone.`);
    } else {
      lines.push(`\nRxGuard Commons did not answer (no reply), so this rests on CareLoop's check alone.`);
    }
  }
  lines.push(`\n${local.disclaimer || ""} Please confirm with Hartley Pharmacy before Margaret takes ${local.candidate} for the first time.`);
  return lines.join("\n");
}

// --- schedule_agent ---

function scheduleAgent({ messages, tools }) {
  const results = toolResults(messages);
  const request = firstUserText(messages);
  const has = (name) => tools.some((t) => t.name === name);
  const state = stateFrom(results);

  const bookMatch = /(\d{4}-\d{2}-\d{2}) at (\d{2}:\d{2})/.exec(request);
  const wantsBook = /book/i.test(request) && Boolean(bookMatch);

  if (wantsBook) {
    const [, date, time] = bookMatch;
    const service = findService(request);
    const bookResults = resultsFor(results, "website_book_appointment");
    if (!bookResults.length) {
      if (!state && has("website_get_care_state")) {
        return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
      }
      return { toolCalls: [{ name: "website_book_appointment", args: { service, date, time, expectedVersion: latestVersion(results, state) } }] };
    }
    const receipt = bookResults[bookResults.length - 1]?.receipt;
    if (receipt?.status === "cancelled") return { text: "The booking was declined at the confirmation step, so nothing was booked." };
    const res = receipt?.result;
    if (res?.ok) {
      return { text: `Booked: ${res.service}, ${res.datePretty} at ${res.time} (reference ${res.reference}). ${res.clinician} at Riverside Clinic.${res.note ? ` Note: ${res.note}` : ""}\n\nShall I add a ride to the care plan for it? Tom usually drives.` };
    }
    if (!res) {
      // No receipt result: the call errored or its outcome is unknown.
      // Surface the actual error text the tool returned (a receipt's
      // error, or the plain-text error when there is no receipt), never
      // a generic "the request failed" and never an invented refusal
      // reason ("the clinic refused it"); never re-list the slot as
      // open when its status is unknown.
      const detail = receipt?.error || bookResults[bookResults.length - 1]?.text || "the request failed";
      return { text: `The booking did not go through (${detail}). Nothing was booked - please check the page before trying again.` };
    }
    // Refused with a real reason: offer alternatives.
    const slotResults = resultsFor(results, "website_find_appointment_slots");
    if (!slotResults.length && has("website_find_appointment_slots")) {
      return { toolCalls: [{ name: "website_find_appointment_slots", args: { service } }] };
    }
    const slots = slotResults[slotResults.length - 1]?.receipt?.result?.slots || [];
    return { text: `That slot could not be booked: ${res.reason}${slots.length ? `\n\nThe nearest open slots are:\n${slotListText(slots)}` : ""}` };
  }

  if (/(what|already|booked|coming up)/i.test(request) && !/(find|book a|new|next available)/i.test(request)) {
    if (!state && has("website_get_care_state")) {
      return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
    }
    if (state) {
      if (!state.appointments.length) return { text: "Margaret has no appointments booked at the moment." };
      return { text: `Margaret's booked appointments:\n${state.appointments.map((a) => `- ${a.service} - ${a.datePretty} at ${a.time} with ${a.clinician} (reference ${a.reference})`).join("\n")}` };
    }
  }

  const slotResults = resultsFor(results, "website_find_appointment_slots");
  if (!slotResults.length && has("website_find_appointment_slots")) {
    const preference = /morning/i.test(request) ? "morning" : /afternoon/i.test(request) ? "afternoon" : undefined;
    return { toolCalls: [{ name: "website_find_appointment_slots", args: { service: findService(request), ...(preference ? { preference } : {}) } }] };
  }
  const found = slotResults[slotResults.length - 1]?.receipt?.result;
  if (!found?.ok) return { text: `I could not look for slots: ${found?.reason || "the clinic diary did not answer."}` };
  if (!found.slots.length) return { text: `No ${found.service} slots are open in the next 7 days. Riverside Clinic's number is on the page if you need one sooner.` };
  return { text: `Here are the open ${found.service} slots this week:\n${slotListText(found.slots.slice(0, 6))}\nTell me which one you'd like and I'll book it - nothing is booked until you pick and confirm.` };
}

function slotListText(slots) {
  return slots.map((s, i) => `${i + 1}. ${s.datePretty} at ${s.time} - ${s.service} with ${s.clinician} [${s.date} ${s.time}]`).join("\n");
}

// --- errands_agent ---

function errandsAgent({ messages, tools }) {
  const results = toolResults(messages);
  const request = firstUserText(messages);
  const has = (name) => tools.some((t) => t.name === name);

  if (/(list|build|make)/i.test(request)) {
    const built = resultsFor(results, "website_build_shopping_list");
    if (!built.length && has("website_build_shopping_list")) {
      return { toolCalls: [{ name: "website_build_shopping_list", args: {} }] };
    }
    const list = built[built.length - 1]?.receipt?.result;
    if (!list?.ok) return { text: "The shopping list could not be built just now." };
    const lines = ["Here is the week's shopping list - it is on the page too, split by where things are bought:"];
    lines.push(`\n**Groceries:** ${list.grocery.length ? list.grocery.map((i) => i.name).join(", ") : "nothing needed"}.`);
    lines.push(`**Pharmacy:** ${list.pharmacy.length ? list.pharmacy.map((i) => i.name).join(", ") : "nothing needed"}.`);
    for (const note of list.dietNotes || []) lines.push(`- ${note}`);
    lines.push(`\n${list.pharmacyNote} Nothing has been ordered - the list is for a family member's own shopping trip.`);
    return { text: lines.join("\n") };
  }

  const state = stateFrom(results);
  if (!state && has("website_get_care_state")) {
    return { toolCalls: [{ name: "website_get_care_state", args: {} }] };
  }
  if (state) {
    const low = state.stock.filter((s) => s.level !== "ok");
    const due = state.medications.filter((m) => m.refillDue);
    const parts = [];
    if (low.length) parts.push(`Running low at home: ${low.map((s) => `${s.name.toLowerCase()} (${s.area})`).join(", ")}.`);
    if (due.length) parts.push(`Medicines due for a refill: ${due.map((m) => m.name).join(", ")} - the medication agent can request those.`);
    return { text: parts.join("\n") || "Nothing is running low right now." };
  }
  return { text: "I could not read the household stock just now." };
}

// --- generic policy for networks this site did not write ---

function genericAgent({ agent, messages, tools }) {
  const results = toolResults(messages);
  const request = firstUserText(messages);

  // After a website tool ran, report what it returned.
  const actionResults = results.filter((r) => r.name?.startsWith("website_"));
  if (actionResults.length) {
    const last = actionResults[actionResults.length - 1];
    return { text: formatForeignResult(last) };
  }

  const internal = tools.filter((t) => t.kind === "agent");
  const websites = tools.filter((t) => t.name?.startsWith("website_"));

  // A delegated internal agent has answered in this turn: relay its
  // answer. Without this, the agent only sees website_ results, so it
  // delegates to the same specialist again on every step until its step
  // budget runs out ("I used up my steps...") - exactly what happened
  // when CareLoop called RxGuard Commons, whose front agent delegates to
  // an interaction auditor. Use this turn's results only, so an answer
  // from an earlier turn is never replayed.
  const turnResults = turnToolResults(messages);
  const delegated = [...turnResults].reverse().find((r) => r.text && internal.some((t) => t.name === r.name));
  if (delegated) {
    return { text: delegated.text };
  }

  // Delegate to the internal agent whose description best matches.
  if (internal.length) {
    const best = bestMatch(internal, request);
    if (best) {
      const args = buildArgs(best, request);
      return { toolCalls: [{ name: best.name, args }] };
    }
  }
  // Or call the shared read whose name best matches.
  if (websites.length) {
    const best = bestMatch(websites, request) || websites[0];
    return { toolCalls: [{ name: best.name, args: buildArgs(best, request) }] };
  }
  // A knowledge agent with nothing callable answers from its own published
  // instructions: quote the lines that mention what was asked.
  const system = messages.find((m) => m.role === "system")?.content || "";
  const tokens = [...new Set((request.toLowerCase().match(/[a-z]{4,}/g) || []))];
  const lines = system.split("\n").map((l) => l.trim()).filter((l) =>
    l.length > 12 && tokens.some((t) => l.toLowerCase().includes(t)));
  if (lines.length) {
    return {
      text: `From my published guidance on this:\n${lines.slice(0, 5).map((l) => `- ${l.replace(/^[-*]\s*/, "")}`).join("\n")}`,
    };
  }
  return {
    text: `I am ${agent.name}, part of the ${agent.networkName || "linked"} network: ${agent.description || ""} I am running under the caller's built-in demo planner, which can only route simple requests to this network's agents and shared reads. For a fuller answer, the visitor can add their own AI provider key in the caller's settings.`,
  };
}

function bestMatch(tools, request) {
  const words = new Set(String(request).toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3));
  let best = null;
  let bestScore = 0;
  for (const tool of tools) {
    const hay = `${tool.name} ${tool.description || ""}`.toLowerCase();
    let score = 0;
    for (const word of words) if (hay.includes(word)) score++;
    if (score > bestScore) { bestScore = score; best = tool; }
  }
  return bestScore > 0 ? best : null;
}

function extractMedicationList(request) {
  const after = /medications?:\s*([^\.]+)/i.exec(request)?.[1]
    || /between\s+(.+?)\s+and\s+(.+?)[\.\?]/i.exec(request)?.slice(1).join(", ");
  if (after) {
    return after.split(/,|\band\b/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
  }
  const lower = ` ${request.toLowerCase()} `;
  return KNOWN_DRUGS.filter((d) => lower.includes(d));
}

function buildArgs(tool, request) {
  const props = tool.parameters?.properties || {};
  const args = {};
  const meds = extractMedicationList(request);
  for (const [name, schema] of Object.entries(props)) {
    if (schema.type === "array") args[name] = meds;
    else if (/drug|medication|name/i.test(name)) args[name] = meds[0] || request.slice(0, 60);
    else if (schema.type === "string") args[name] = request;
  }
  return args;
}

function formatForeignResult(result) {
  const data = result.receipt?.result ?? result.text ?? "";
  if (typeof data === "string") return data;
  if (data && typeof data === "object") {
    const lines = [];
    const walk = (value, depth) => {
      if (depth > 2 || value === null || value === undefined) return;
      if (Array.isArray(value)) { value.slice(0, 8).forEach((v) => walk(v, depth + 1)); return; }
      if (typeof value === "object") {
        const severity = value.severity || value.classification || value.level;
        const pair = [value.medication_a, value.medication_b, value.drug_a, value.drug_b, value.a, value.b].filter(Boolean).join(" + ");
        const note = value.note || value.description || value.message || value.recommendation;
        if (pair || severity || note) lines.push(`- ${[pair, severity, note].filter(Boolean).join(" - ")}`);
        else Object.values(value).forEach((v) => walk(v, depth + 1));
        return;
      }
      // Only strings carry findings; bare numbers and booleans (counts,
      // flags) are noise in a prose answer.
      if (typeof value === "string" && value.trim()) lines.push(value);
    };
    walk(data, 0);
    if (lines.length) return lines.join("\n");
    return JSON.stringify(data).slice(0, 1200);
  }
  return String(data);
}

// --- the model itself ---

// Tool-call ids must be unique within a turn: tool results are matched
// back to their calls by id, and two calls made in the same millisecond
// used to share an id (local-${Date.now()}-${i}), which misattributed
// one call's receipt to the other.
let callSeq = 0;

const POLICIES = {
  care_coordinator: coordinator,
  medication_agent: medicationAgent,
  schedule_agent: scheduleAgent,
  errands_agent: errandsAgent,
};

export class LocalModel {
  constructor() {
    this.name = "Built-in demo planner (local, deterministic)";
    this.isLocal = true;
  }

  // Same shape as the LLM client's result: {text} or {toolCalls}.
  async complete({ agent, messages, tools }) {
    const policy = agent.networkName === "careloop" ? POLICIES[agent.name] : null;
    const outcome = (policy || genericAgent)({ agent, messages, tools });
    return {
      text: outcome.text || "",
      toolCalls: (outcome.toolCalls || []).map((call) => ({
        id: `local-${++callSeq}`,
        name: call.name,
        args: call.args || {},
      })),
    };
  }
}
