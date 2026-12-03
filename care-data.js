// CareLoop's data and business rules, as pure functions with no page state.
//
// script.js (the page) and bridge/bridge-actions.js (the reads other agent
// sites may call) both use this module, so the assistant, the page's own
// buttons and other sites' agents all follow one set of rules. Dates are
// always worked out from the clock passed in, never stored, so a page left
// open overnight still answers for the right day.

export const SITE_NAME = "CareLoop";

export const PROFILE = {
  name: "Margaret Doyle",
  shortName: "Margaret",
  age: 78,
  livesAlone: true,
  conditions: ["High blood pressure", "Type 2 diabetes", "Mild arthritis in both knees"],
  allergies: ["Penicillin (rash)"],
  diet: ["Low sodium", "Low sugar", "No grapefruit (interacts with her statin)"],
  gp: "Dr. A. Patel, Riverside Clinic",
  family: [
    { name: "Sarah", relation: "Daughter", role: "Main coordinator" },
    { name: "Tom", relation: "Son", role: "Drives to appointments" },
  ],
  emergencyContact: "Sarah (daughter) - number is on the fridge card, not published here",
};

export const PHARMACY = {
  name: "Hartley Pharmacy",
  address: "14 Mill Road",
  phone: "555-0142",
  hours: "Mon-Sat 8:30-18:00, Sun 10:00-13:00",
  refillPolicy: "Refills can be requested when a medicine runs out within 14 days. Ready two days after the request.",
};

export const CLINIC = {
  name: "Riverside Clinic",
  address: "220 River Street",
  phone: "555-0119",
  hours: "Mon-Fri 8:00-18:00, Sat 9:00-12:00",
};

// One entry per medicine. `times` are the daily dose times on a 24-hour
// clock; `perDay` is how many tablets one day uses; `tabletsLeft` is the
// count the family last recorded. Days left and the run-out date are derived.
export const MEDICATIONS = [
  { id: "lisinopril", name: "Lisinopril", dose: "10 mg tablet", times: ["08:00"], perDay: 1, tabletsLeft: 6, purpose: "Blood pressure" },
  { id: "metformin", name: "Metformin", dose: "500 mg tablet", times: ["08:00", "18:00"], perDay: 2, tabletsLeft: 20, purpose: "Blood sugar" },
  { id: "atorvastatin", name: "Atorvastatin", dose: "20 mg tablet", times: ["21:00"], perDay: 1, tabletsLeft: 25, purpose: "Cholesterol" },
  { id: "vitamin-d3", name: "Vitamin D3", dose: "1000 IU capsule", times: ["08:00"], perDay: 1, tabletsLeft: 40, purpose: "Bone health" },
  { id: "paracetamol", name: "Paracetamol", dose: "500 mg tablet, as needed, at most 4 a day", times: [], perDay: 0, tabletsLeft: 12, purpose: "Pain relief" },
];

// A small, educational interaction table. Keys are generic names, lower case.
// It is a subset for demonstration: the pharmacist's word always wins, and
// every answer that uses this table must say so.
export const INTERACTIONS = [
  { a: "ibuprofen", b: "lisinopril", severity: "moderate", note: "Ibuprofen and other anti-inflammatory painkillers can make lisinopril work less well, and together they can strain the kidneys, especially in older adults." },
  { a: "ibuprofen", b: "metformin", severity: "moderate", note: "Anti-inflammatory painkillers can reduce kidney function; while kidneys are under strain, metformin can build up in the body." },
  { a: "aspirin", b: "lisinopril", severity: "moderate", note: "Regular aspirin can blunt how well lisinopril controls blood pressure. A daily low-dose aspirin prescribed by a doctor is different from occasional pain relief use." },
  { a: "grapefruit", b: "atorvastatin", severity: "moderate", note: "Grapefruit can raise atorvastatin levels and with them the chance of muscle aches. Margaret's diet already excludes it." },
  { a: "alcohol", b: "metformin", severity: "major", note: "Alcohol with metformin raises the risk of a rare but serious build-up of lactic acid. Best avoided." },
];

export const DRUG_ALIASES = {
  advil: "ibuprofen",
  motrin: "ibuprofen",
  nurofen: "ibuprofen",
  tylenol: "paracetamol",
  acetaminophen: "paracetamol",
  aspirin: "aspirin",
  wine: "alcohol",
  beer: "alcohol",
};

// Clinic services and their weekly slot patterns. `days` uses 0 = Sunday.
// A slot is "taken" when the deterministic hash below says so, or when an
// appointment already sits on it, so every visitor sees the same diary.
export const SERVICES = [
  { id: "gp-check-up", name: "GP check-up", clinician: "Dr. A. Patel", minutes: 30, days: [1, 2, 3, 4, 5], times: ["09:00", "09:30", "10:30", "11:00", "14:30", "15:30"] },
  { id: "blood-test", name: "Blood test", clinician: "Clinic nurse", minutes: 15, days: [1, 2, 3, 4, 5, 6], times: ["08:00", "08:30", "09:00"], note: "Fasting: nothing to eat after midnight the night before." },
  { id: "physiotherapy", name: "Physiotherapy", clinician: "J. Okafor, physiotherapist", minutes: 45, days: [1, 3, 5], times: ["10:00", "10:30", "11:30", "14:00"] },
  { id: "diabetes-review", name: "Diabetes review", clinician: "Dr. A. Patel", minutes: 30, days: [2, 4], times: ["09:30", "10:00", "13:30"] },
];

// Household stock the family tracks. The shopping list is built from the
// items whose level is "low" or "out", split by where they are bought, with
// Margaret's dietary rules applied as notes.
export const STOCK = [
  { id: "bread", name: "Low-sodium bread", area: "grocery", level: "low" },
  { id: "milk", name: "Semi-skimmed milk, 1 litre", area: "grocery", level: "ok" },
  { id: "eggs", name: "Free-range eggs, box of 6", area: "grocery", level: "low" },
  { id: "spinach", name: "Fresh spinach", area: "grocery", level: "ok" },
  { id: "biscuits", name: "Sugar-free biscuits", area: "grocery", level: "out", note: "Sugar-free only (low-sugar diet)." },
  { id: "pads", name: "Incontinence pads, pack", area: "pharmacy", level: "low" },
  { id: "batteries", name: "Hearing-aid batteries, size 13", area: "pharmacy", level: "low" },
  { id: "plasters", name: "Assorted plasters", area: "pharmacy", level: "ok" },
];

export const PARTNER = {
  label: "RxGuard Commons",
  networkUrl: "https://ihnpop.github.io/rxguard-commons/rxguard_commons",
  pageUrl: "https://ihnpop.github.io/rxguard-commons/",
  what: "An independent medication-safety desk on another website. After you agree, the medication agent can ask it for a second, independent interaction check. It never receives Margaret's name or details - only medicine names.",
};

export const CANNOT_DO = [
  "Order or pay for anything, including groceries, taxis or takeaways",
  "Book travel, hotels or tickets",
  "Give medical advice, change a dose, or replace the pharmacist or Dr. Patel",
  "Contact anyone outside this page, or send messages or email",
  "See or change anyone else's records",
];

// ---------- date helpers ----------

const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfDay(date) {
  const d = new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDays(date, days) {
  return new Date(startOfDay(date).getTime() + days * DAY_MS);
}

export function isoDate(date) {
  const d = startOfDay(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function prettyDate(date) {
  return startOfDay(date).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
  });
}

export function parseIsoDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ""));
  if (!match) return null;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

// A small stable hash, so "taken" slots and reference codes are the same on
// every visit and every machine, without any stored state.
export function hashText(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0);
}

export function referenceCode(prefix, seed) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let h = hashText(seed);
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += alphabet[h % alphabet.length];
    h = Math.floor(h / alphabet.length) + 97 * (i + 1);
  }
  return `${prefix}-${code}`;
}

// ---------- medication rules ----------

export function medStatus(med, now) {
  if (!med.perDay) {
    return { daysLeft: null, runsOut: null, due: false, label: "As needed" };
  }
  const daysLeft = Math.floor(med.tabletsLeft / med.perDay);
  const runsOut = addDays(now, daysLeft);
  return {
    daysLeft,
    runsOut: isoDate(runsOut),
    runsOutPretty: prettyDate(runsOut),
    due: daysLeft <= 7,
    label: daysLeft <= 0 ? "Out of tablets" : `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`,
  };
}

export function normalizeDrug(name) {
  const key = String(name || "").trim().toLowerCase();
  return DRUG_ALIASES[key] || key;
}

// Check one candidate medicine (or food/drink) against the current list.
// Returns plain data; callers phrase the answer and must add the disclaimer
// that this table is a small educational subset.
export function checkInteractions(candidateRaw, medications = MEDICATIONS) {
  const candidate = normalizeDrug(candidateRaw);
  const current = medications.map((m) => normalizeDrug(m.name));
  if (current.includes(candidate)) {
    return {
      candidate: candidateRaw,
      alreadyPrescribed: true,
      matches: [],
      summary: `${candidateRaw} is already on Margaret's medication list. Whether it still suits her is a question for Dr. Patel or the pharmacist, not for a self-check.`,
    };
  }
  const matches = [];
  for (const rule of INTERACTIONS) {
    const other = rule.a === candidate ? rule.b : rule.b === candidate ? rule.a : null;
    if (other && current.includes(other)) {
      const med = medications[current.indexOf(other)];
      matches.push({ with: med.name, severity: rule.severity, note: rule.note });
    }
  }
  return {
    candidate: candidateRaw,
    alreadyPrescribed: false,
    matches,
    summary: matches.length
      ? `CareLoop's table flags ${matches.length} interaction${matches.length === 1 ? "" : "s"} between ${candidateRaw} and Margaret's current medicines.`
      : `CareLoop's table lists no interaction between ${candidateRaw} and Margaret's current medicines. The table is small, so this is not a guarantee: check with Hartley Pharmacy before first use.`,
  };
}

// ---------- appointment rules ----------

export function serviceById(id) {
  return SERVICES.find((s) => s.id === id) || null;
}

function slotTaken(service, dateIso, time) {
  return hashText(`${dateIso}|${service.id}|${time}`) % 3 === 0;
}

function minutesOf(time) {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

// Open slots for the next `days` days, worked out from the patterns above.
// Existing appointments block their own slot and flag overlaps. A slot is
// {serviceId, service, clinician, date, datePretty, time, note?}.
export function findSlots({ serviceId, now, appointments = [], days = 7, preference = null }) {
  const service = serviceById(serviceId);
  if (!service) return { ok: false, reason: `Unknown service "${serviceId}".`, field: "service" };
  const slots = [];
  const today = startOfDay(now);
  for (let offset = 0; offset < days; offset++) {
    const date = addDays(today, offset);
    if (!service.days.includes(date.getDay())) continue;
    for (const time of service.times) {
      if (offset === 0 && minutesOf(time) <= now.getHours() * 60 + now.getMinutes() + 60) continue;
      const dateIso = isoDate(date);
      if (slotTaken(service, dateIso, time)) continue;
      const clash = appointments.find((a) => a.date === dateIso
        && Math.abs(minutesOf(a.time) - minutesOf(time)) < Math.max(a.minutes || 30, service.minutes));
      if (clash) continue;
      if (preference === "morning" && minutesOf(time) >= 12 * 60) continue;
      if (preference === "afternoon" && minutesOf(time) < 12 * 60) continue;
      slots.push({
        serviceId: service.id,
        service: service.name,
        clinician: service.clinician,
        date: dateIso,
        datePretty: prettyDate(date),
        time,
        note: service.note || null,
      });
    }
  }
  return { ok: true, service: service.name, slots };
}

// The whole booking check, read-only. bookAppointment in script.js calls the
// same check first, and the confirmation dialog shows its result.
export function checkBooking({ serviceId, date, time }, now, appointments = []) {
  const service = serviceById(serviceId);
  if (!service) return { ok: false, reason: `Unknown service "${serviceId}".`, field: "service" };
  const day = parseIsoDate(date);
  if (!day) return { ok: false, reason: `"${date}" is not a date in YYYY-MM-DD form.`, field: "date" };
  const today = startOfDay(now);
  const offset = Math.round((startOfDay(day) - today) / DAY_MS);
  if (offset < 0) return { ok: false, reason: "That date has already passed.", field: "date" };
  if (offset > 13) return { ok: false, reason: "CareLoop books at most two weeks ahead. For anything later, call Riverside Clinic.", field: "date" };
  if (!service.days.includes(day.getDay())) {
    return { ok: false, reason: `${service.name} is not offered on ${prettyDate(day)}.`, field: "date" };
  }
  if (!service.times.includes(time)) {
    return { ok: false, reason: `${service.name} has no ${time} slot. Offered times: ${service.times.join(", ")}.`, field: "time" };
  }
  if (slotTaken(service, date, time)) {
    return { ok: false, reason: `The ${time} slot on ${prettyDate(day)} is already taken.`, field: "time" };
  }
  const clash = appointments.find((a) => a.date === date
    && Math.abs(minutesOf(a.time) - minutesOf(time)) < Math.max(a.minutes || 30, service.minutes));
  if (clash) {
    return { ok: false, reason: `That overlaps Margaret's ${clash.service} at ${clash.time} on ${prettyDate(day)}.`, field: "time" };
  }
  return {
    ok: true,
    service: service.name,
    clinician: service.clinician,
    date,
    datePretty: prettyDate(day),
    time,
    note: service.note || null,
    reference: referenceCode("CL", `${serviceId}|${date}|${time}`),
  };
}

// ---------- shopping rules ----------

export function buildShoppingList(stock = STOCK) {
  const needed = stock.filter((item) => item.level === "low" || item.level === "out");
  const line = (item) => ({
    id: item.id,
    name: item.name,
    level: item.level,
    note: item.note || (item.level === "out" ? "Run out." : "Running low."),
  });
  return {
    grocery: needed.filter((i) => i.area === "grocery").map(line),
    pharmacy: needed.filter((i) => i.area === "pharmacy").map(line),
    dietNotes: [
      "Low sodium and low sugar, per Margaret's diet.",
      "No grapefruit or grapefruit juice (interacts with atorvastatin).",
    ],
    pharmacyNote: `Hartley Pharmacy, ${PHARMACY.address}. ${PHARMACY.hours}.`,
  };
}

// Public facts about the site, and nothing about one family's records. This
// is the one read the bridge shares with other agent sites.
export function servicesInfo() {
  return {
    site: SITE_NAME,
    whatItDoes: "Coordinates one family's care week: medication refills, clinic appointments, shopping and a shared care plan, planned by a small network of agents that runs in the visitor's browser.",
    services: SERVICES.map((s) => ({ name: s.name, clinician: s.clinician, minutes: s.minutes })),
    clinic: { ...CLINIC },
    pharmacy: { ...PHARMACY },
    howBookingWorks: "Visitors ask the assistant on the CareLoop page. Anything that cannot be undone - a refill request or a booking - is shown to the visitor for confirmation before it happens.",
    partner: { name: PARTNER.label, page: PARTNER.pageUrl, what: PARTNER.what },
    cannotDo: [...CANNOT_DO],
  };
}
