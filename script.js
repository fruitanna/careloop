// CareLoop's page logic. One page object, App.page, holds the family's care
// state and every operation on it. The page's own buttons and forms call
// these operations, and site-actions.js registers the same operations with
// the agent runtime, so the assistant and the visitor follow one set of
// rules and always see the same state.
//
// Operations refuse bad input by returning {ok: false, reason, field} and
// changing nothing; they throw only on unexpected failures. Every mutation
// bumps `version`; the two irreversible operations take `expectedVersion`
// and refuse a stale one, so a visitor never confirms one state and books
// another.
//
// This module also renders the page, but only in a browser: every DOM touch
// is guarded, so tests can import the operations under Node.

import {
  PROFILE, PHARMACY, CLINIC, MEDICATIONS, SERVICES, STOCK, PARTNER, CANNOT_DO,
  addDays, isoDate, prettyDate, medStatus, checkInteractions, findSlots,
  checkBooking, buildShoppingList, servicesInfo, referenceCode,
} from "./care-data.js";

class CarePage {
  constructor() {
    // Tests pin the clock; the page uses the real one.
    this.clock = () => new Date();
    this.reset();
  }

  reset() {
    const now = this.clock();
    this.version = 1;
    this.medications = MEDICATIONS.map((m) => ({ ...m, refill: null }));
    this.appointments = [
      {
        serviceId: "physiotherapy", service: "Physiotherapy", clinician: "J. Okafor, physiotherapist",
        date: isoDate(addDays(now, 1)), time: "10:30", minutes: 45,
        reference: referenceCode("CL", `physiotherapy|${isoDate(addDays(now, 1))}|10:30`),
        ride: "Tom is driving her.",
      },
      {
        serviceId: "blood-test", service: "Blood test", clinician: "Clinic nurse",
        date: isoDate(addDays(now, 3)), time: "08:30", minutes: 15,
        reference: referenceCode("CL", `blood-test|${isoDate(addDays(now, 3))}|08:30`),
        ride: "Sarah is driving her. Fasting from midnight.",
      },
    ];
    this.planTasks = [
      { id: "task-visit", title: "Tom visits - bring the hearing-aid batteries", date: isoDate(addDays(now, 2)), time: "15:00", owner: "Tom", done: false },
      { id: "task-call", title: "Phone Riverside Clinic about the blood test results", date: isoDate(addDays(now, 4)), time: "11:00", owner: "Sarah", done: false },
    ];
    this.shoppingList = null;
    this.taskSeq = 0;
  }

  now() {
    return this.clock();
  }

  bump() {
    this.version += 1;
    return this.version;
  }

  // ----- reads -----

  getState() {
    const now = this.now();
    const meds = this.medications.map((m) => {
      const status = medStatus(m, now);
      return {
        id: m.id, name: m.name, dose: m.dose, purpose: m.purpose,
        times: [...m.times], tabletsLeft: m.tabletsLeft,
        daysLeft: status.daysLeft, runsOut: status.runsOut, runsOutPretty: status.runsOutPretty,
        refillDue: status.due && !m.refill,
        refill: m.refill ? { ...m.refill } : null,
      };
    });
    return {
      today: isoDate(now),
      todayPretty: prettyDate(now),
      version: this.version,
      profile: {
        name: PROFILE.name, age: PROFILE.age, conditions: [...PROFILE.conditions],
        allergies: [...PROFILE.allergies], diet: [...PROFILE.diet], gp: PROFILE.gp,
        family: PROFILE.family.map((f) => ({ ...f })),
      },
      medications: meds,
      appointments: this.appointments.map((a) => ({ ...a, datePretty: prettyDate(new Date(`${a.date}T12:00:00`)) })),
      planTasks: this.planTasks.map((t) => ({ ...t, datePretty: prettyDate(new Date(`${t.date}T12:00:00`)) })),
      shoppingList: this.shoppingList ? JSON.parse(JSON.stringify(this.shoppingList)) : null,
      stock: STOCK.map((s) => ({ ...s })),
      facts: {
        pharmacy: { ...PHARMACY },
        clinic: { ...CLINIC },
        services: SERVICES.map((s) => ({ id: s.id, name: s.name, clinician: s.clinician, minutes: s.minutes })),
        partner: { name: PARTNER.label, page: PARTNER.pageUrl, network: PARTNER.networkUrl, what: PARTNER.what },
        cannotDo: [...CANNOT_DO],
      },
    };
  }

  servicesInfo() {
    return servicesInfo();
  }

  checkMedication(args) {
    const name = String(args?.medication || "").trim();
    if (!name) return { ok: false, reason: "Name the medicine to check.", field: "medication" };
    const result = checkInteractions(name, this.medications);
    return {
      ok: true,
      ...result,
      currentMedicines: this.medications.map((m) => m.name),
      disclaimer: "CareLoop's interaction table is a small educational subset, not medical advice. The pharmacist at Hartley Pharmacy has the final word.",
    };
  }

  findAppointmentSlots(args) {
    const result = findSlots({
      serviceId: args?.service,
      now: this.now(),
      appointments: this.appointments,
      days: 7,
      preference: args?.preference || null,
    });
    if (!result.ok) return result;
    return { ok: true, service: result.service, slots: result.slots.slice(0, 12) };
  }

  // ----- writes (visible on the page, undoable there) -----

  buildShoppingList() {
    this.shoppingList = buildShoppingList(STOCK);
    const version = this.bump();
    this.render();
    return { ok: true, version, ...this.shoppingList };
  }

  addPlanTask(args) {
    const title = String(args?.title || "").trim();
    if (!title) return { ok: false, reason: "The task needs a title.", field: "title" };
    if (title.length > 140) return { ok: false, reason: "Keep the title under 140 characters.", field: "title" };
    const date = String(args?.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: "Give the date as YYYY-MM-DD.", field: "date" };
    const task = {
      id: `task-${Date.now()}-${++this.taskSeq}`,
      title,
      date,
      time: args?.time || null,
      owner: String(args?.owner || "Family").slice(0, 40),
      done: false,
    };
    this.planTasks.push(task);
    this.planTasks.sort((a, b) => `${a.date} ${a.time || ""}`.localeCompare(`${b.date} ${b.time || ""}`));
    const version = this.bump();
    this.render();
    return { ok: true, version, task: { ...task, datePretty: prettyDate(new Date(`${date}T12:00:00`)) } };
  }

  // ----- irreversible operations (confirmation first, version checked) -----

  checkRefill(args) {
    const med = this.medications.find((m) => m.id === args?.medicationId);
    if (!med) return { ok: false, reason: `Unknown medicine "${args?.medicationId}".`, field: "medicationId" };
    if (med.refill) return { ok: false, reason: `A refill of ${med.name} was already requested (reference ${med.refill.reference}); it will be ready ${med.refill.readyPretty}.`, field: "medicationId" };
    const status = medStatus(med, this.now());
    if (status.daysLeft !== null && status.daysLeft > 14) {
      return { ok: false, reason: `${med.name} still has ${status.daysLeft} days of tablets. Hartley Pharmacy accepts a refill when a medicine runs out within 14 days.`, field: "medicationId" };
    }
    if (args?.expectedVersion !== undefined && args.expectedVersion !== this.version) {
      return { ok: false, reason: "The care plan changed since you last looked. Read the current state and try again.", field: "expectedVersion" };
    }
    const ready = addDays(this.now(), 2);
    return {
      ok: true,
      medication: med.name,
      dose: med.dose,
      pharmacy: PHARMACY.name,
      readyDate: isoDate(ready),
      readyPretty: prettyDate(ready),
      reference: referenceCode("RF", `${med.id}|${isoDate(this.now())}`),
    };
  }

  requestRefill(args) {
    const check = this.checkRefill(args);
    if (!check.ok) return check;
    const med = this.medications.find((m) => m.id === args.medicationId);
    med.refill = { reference: check.reference, requestedOn: isoDate(this.now()), readyDate: check.readyDate, readyPretty: check.readyPretty };
    const version = this.bump();
    this.render();
    return { ok: true, version, ...check };
  }

  checkBooking(args) {
    const check = checkBooking(
      { serviceId: args?.service, date: args?.date, time: args?.time },
      this.now(),
      this.appointments,
    );
    if (!check.ok) return check;
    if (args?.expectedVersion !== undefined && args.expectedVersion !== this.version) {
      return { ok: false, reason: "The care plan changed since you last looked. Read the current state and try again.", field: "expectedVersion" };
    }
    return check;
  }

  bookAppointment(args) {
    const check = this.checkBooking(args);
    if (!check.ok) return check;
    const service = SERVICES.find((s) => s.id === args.service);
    const appointment = {
      serviceId: service.id, service: service.name, clinician: service.clinician,
      date: args.date, time: args.time, minutes: service.minutes,
      reference: check.reference, ride: null,
    };
    this.appointments.push(appointment);
    this.appointments.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    const version = this.bump();
    this.render();
    return { ok: true, version, ...check };
  }

  catalogIds() {
    return this.medications.map((m) => m.id);
  }

  serviceIds() {
    return SERVICES.map((s) => s.id);
  }

  // ----- rendering (browser only) -----

  render() {
    if (typeof document === "undefined") return;
    const root = document.querySelector("#care-app");
    if (!root) return;
    const state = this.getState();
    renderInto(root, state, this);
  }
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function renderInto(root, state, page) {
  const due = state.medications.filter((m) => m.refillDue);
  const next = state.appointments[0];
  const openTasks = state.planTasks.filter((t) => !t.done);
  const lowCount = state.stock.filter((s) => s.level !== "ok").length;

  root.querySelector("#dash-summary").innerHTML = `
    <div class="dash-card ${due.length ? "dash-alert" : ""}">
      <span class="dash-num">${due.length}</span>
      <span class="dash-label">refill${due.length === 1 ? "" : "s"} due this week</span>
    </div>
    <div class="dash-card">
      <span class="dash-num">${next ? esc(next.time) : "-"}</span>
      <span class="dash-label">next appointment: ${next ? `${esc(next.service)}, ${esc(next.datePretty)}` : "none booked"}</span>
    </div>
    <div class="dash-card">
      <span class="dash-num">${lowCount}</span>
      <span class="dash-label">things running low at home</span>
    </div>
    <div class="dash-card">
      <span class="dash-num">${openTasks.length}</span>
      <span class="dash-label">open tasks on the care plan</span>
    </div>`;

  root.querySelector("#med-list").innerHTML = state.medications.map((m) => `
    <tr>
      <td><strong>${esc(m.name)}</strong><br><span class="muted">${esc(m.dose)} - ${esc(m.purpose)}</span></td>
      <td>${m.times.length ? m.times.map(esc).join(" &amp; ") : "As needed"}</td>
      <td>${m.daysLeft === null ? "As needed" : `${m.tabletsLeft} left - runs out ${esc(m.runsOutPretty)}`}</td>
      <td>${m.refill
        ? `<span class="pill pill-ok">Refill requested - ready ${esc(m.refill.readyPretty)} (${esc(m.refill.reference)})</span>`
        : m.refillDue
          ? `<span class="pill pill-warn">Refill due</span><br><button type="button" class="mini-btn" data-refill="${esc(m.id)}">Request refill</button>`
          : `<span class="pill">In good supply</span>`}</td>
    </tr>`).join("");

  root.querySelector("#appt-list").innerHTML = state.appointments.map((a) => `
    <li>
      <strong>${esc(a.service)}</strong> - ${esc(a.datePretty)} at ${esc(a.time)} with ${esc(a.clinician)}
      <br><span class="muted">Reference ${esc(a.reference)}${a.ride ? ` - ${esc(a.ride)}` : ""}${a.serviceId === "blood-test" ? " - Fasting from midnight the night before." : ""}</span>
    </li>`).join("") || "<li>No appointments booked.</li>";

  const list = state.shoppingList;
  root.querySelector("#shop-list").innerHTML = list ? `
    <div class="shop-cols">
      <div><h4>Groceries</h4><ul>${list.grocery.map((i) => `<li>${esc(i.name)} <span class="muted">(${esc(i.note)})</span></li>`).join("") || "<li>Nothing needed.</li>"}</ul></div>
      <div><h4>Pharmacy</h4><ul>${list.pharmacy.map((i) => `<li>${esc(i.name)} <span class="muted">(${esc(i.note)})</span></li>`).join("") || "<li>Nothing needed.</li>"}</ul>
      <p class="muted">${esc(list.pharmacyNote)}</p></div>
    </div>
    <p class="muted">${list.dietNotes.map(esc).join(" ")}</p>`
    : `<p class="muted">No list yet. Build one and CareLoop works out what is running low, split between the grocery shop and ${esc(state.facts.pharmacy.name)}, with Margaret's dietary rules applied.</p>`;

  root.querySelector("#plan-list").innerHTML = state.planTasks.map((t) => `
    <li class="${t.done ? "done" : ""}">
      <strong>${esc(t.datePretty)}${t.time ? `, ${esc(t.time)}` : ""}</strong> - ${esc(t.title)}
      <span class="pill">${esc(t.owner)}</span>
    </li>`).join("") || "<li>No tasks on the plan.</li>";
}

export const App = { page: new CarePage() };

// ----- page wiring (browser only) -----

if (typeof document !== "undefined") {
  const page = App.page;
  const ready = () => {
    page.render();

    // Refill buttons in the medication table.
    document.querySelector("#med-list")?.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-refill]");
      if (!button) return;
      const args = { medicationId: button.dataset.refill, expectedVersion: page.version };
      const check = page.checkRefill(args);
      const note = document.querySelector("#page-note");
      if (!check.ok) { note.textContent = check.reason; return; }
      const confirmed = await confirmOnPage(
        `Request a refill of ${check.medication}?`,
        `${check.medication} (${check.dose}) from ${check.pharmacy}, ready ${check.readyPretty}. Reference ${check.reference}. This is a demo: no pharmacy is contacted.`,
        "Request the refill",
      );
      if (!confirmed) { note.textContent = "Refill not requested."; return; }
      const result = page.requestRefill(args);
      note.textContent = result.ok
        ? `Refill of ${result.medication} requested - ready ${result.readyPretty} (reference ${result.reference}).`
        : result.reason;
    });

    // Booking form: the service select is filled from the same SERVICES
    // the assistant offers, and the slot select from the same findSlots
    // the assistant uses - one source of truth for both.
    const serviceSel = document.querySelector("#book-service");
    const slotSel = document.querySelector("#book-slot");
    if (serviceSel && !serviceSel.options.length) {
      serviceSel.innerHTML = SERVICES.map((s) => `<option value="${s.id}">${s.name}</option>`).join("");
    }
    const refreshSlots = () => {
      const found = page.findAppointmentSlots({ service: serviceSel.value });
      slotSel.innerHTML = found.ok && found.slots.length
        ? found.slots.slice(0, 10).map((s) => `<option value="${s.date}|${s.time}">${s.datePretty} at ${s.time}</option>`).join("")
        : `<option value="">No open slots this week</option>`;
    };
    if (serviceSel && slotSel) {
      refreshSlots();
      serviceSel.addEventListener("change", refreshSlots);
      document.querySelector("#book-form")?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const note = document.querySelector("#page-note");
        if (!slotSel.value) { note.textContent = "Pick a slot first."; return; }
        const [date, time] = slotSel.value.split("|");
        const args = { service: serviceSel.value, date, time, expectedVersion: page.version };
        const check = page.checkBooking(args);
        if (!check.ok) { note.textContent = check.reason; return; }
        const confirmed = await confirmOnPage(
          `Book the ${check.service}?`,
          `${check.service} with ${check.clinician} on ${check.datePretty} at ${check.time}. Reference ${check.reference}.${check.note ? ` ${check.note}` : ""} This is a demo: no clinic is contacted.`,
          "Book it",
        );
        if (!confirmed) { note.textContent = "Nothing was booked."; return; }
        const result = page.bookAppointment(args);
        note.textContent = result.ok
          ? `Booked: ${result.service} on ${result.datePretty} at ${result.time} (reference ${result.reference}).`
          : result.reason;
        refreshSlots();
      });
    }

    document.querySelector("#build-list")?.addEventListener("click", () => {
      page.buildShoppingList();
      document.querySelector("#page-note").textContent = "Shopping list built from what is running low.";
    });

    document.querySelector("#task-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = event.target;
      const result = page.addPlanTask({
        title: form.elements.title.value,
        date: form.elements.date.value,
        time: form.elements.time.value || null,
        owner: form.elements.owner.value || "Family",
      });
      document.querySelector("#page-note").textContent = result.ok ? "Task added to the care plan." : result.reason;
      if (result.ok) form.reset();
    });
  };

  // A small confirmation dialog for the page's own irreversible buttons,
  // the same pattern the assistant's dialog follows.
  function confirmOnPage(title, sentence, confirmLabel) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "assistant-review";
      const heading = document.createElement("h2");
      heading.textContent = title;
      heading.tabIndex = -1;
      const text = document.createElement("p");
      text.textContent = sentence;
      const yes = document.createElement("button");
      yes.textContent = confirmLabel;
      yes.addEventListener("click", () => dialog.close("confirm"));
      const no = document.createElement("button");
      no.textContent = "Not now";
      no.className = "assistant-decline";
      no.addEventListener("click", () => dialog.close("decline"));
      dialog.append(heading, text, yes, no);
      dialog.addEventListener("close", () => { resolve(dialog.returnValue === "confirm"); dialog.remove(); });
      document.body.append(dialog);
      dialog.showModal();
      heading.focus();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ready);
  } else {
    ready();
  }
}
