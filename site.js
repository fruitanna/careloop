// Mounts the assistant on this page and gives the runtime this site's
// dialog wording for its irreversible actions. The dialogs restate the
// exact medication or appointment being confirmed, read fresh from the
// page's own state - a read-only check first, so a request that would be
// refused never opens a dialog at all.

import { boot } from "./runtime/index.js";
import { App } from "./script.js";

const GREETING = `Hello - I'm Margaret's care assistant. I can check her medicine safety, request refills, find and book clinic appointments, build the weekly shopping list and update her care plan. Try one of the suggestions below, or just ask. Everything here is demo data and stays in your browser.`;

// reviewDetails(item) returns the lines the dialog shows for one action;
// App.page's read-only check produces them, and a refused request returns
// null so the dialog never opens.
const DIALOGS = {
  request_refill: {
    title: "Send this refill request?",
    confirmLabel: "Yes, request refill",
    reviewDetails: (item) => {
      const check = App.page.checkRefill({
        medicationId: item.arguments?.medicationId,
        expectedVersion: item.arguments?.expectedVersion,
      });
      if (!check.ok) return null;
      return [
        ["Medication", `${check.medication} ${check.dose}`],
        ["Pharmacy", check.pharmacy],
        ["Ready", check.readyPretty],
        ["Reference", check.reference],
      ];
    },
  },
  book_appointment: {
    title: "Book this appointment?",
    confirmLabel: "Yes, book it",
    reviewDetails: (item) => {
      const check = App.page.checkBooking({
        service: item.arguments?.service,
        date: item.arguments?.date,
        time: item.arguments?.time,
        expectedVersion: item.arguments?.expectedVersion,
      });
      if (!check.ok) return null;
      return [
        ["Appointment", check.service],
        ["When", `${check.datePretty} at ${check.time}`],
        ["With", check.clinician],
        ["Where", "Riverside Clinic, 14 Elm Street"],
      ];
    },
  },
};

function reviewActions(items) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "cl-review";
    const heading = document.createElement("h2");
    heading.tabIndex = -1;
    const intro = document.createElement("p");
    intro.textContent = "The assistant is asking to do this on this website. Nothing has happened yet.";
    const box = document.createElement("div");
    box.className = "cl-review-box";
    const buttons = document.createElement("div");
    buttons.className = "cl-review-buttons";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      // finish() can run before showModal() - when the action would be
      // refused and no dialog is ever asked for. close() on a dialog that
      // was never opened throws, which used to reject the confirmation
      // promise and turn the refusal into a silent "unknown" outcome.
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(value);
    };
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Not now";
    cancel.addEventListener("click", () => finish(false));
    buttons.append(cancel);
    for (const item of items) {
      const spec = DIALOGS[item.action];
      if (!spec) {
        finish(false);
        return;
      }
      const details = spec.reviewDetails(item);
      if (!details) {
        // The action would be refused; never ask about it.
        finish(false);
        return;
      }
      heading.textContent = spec.title;
      const table = document.createElement("dl");
      for (const [term, value] of details) {
        const dt = document.createElement("dt");
        dt.textContent = term;
        const dd = document.createElement("dd");
        dd.textContent = value;
        table.append(dt, dd);
      }
      box.append(table);
      const confirm = document.createElement("button");
      confirm.type = "button";
      confirm.className = "primary";
      confirm.textContent = spec.confirmLabel;
      confirm.addEventListener("click", () => finish(true));
      buttons.append(confirm);
    }
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.append(heading, intro, box, buttons);
    document.body.append(dialog);
    dialog.showModal();
    heading.focus();
  });
}

// Exported for the Node test suite, which drives reviewActions with a
// stub document to regression-test the chat confirmation path.
export { DIALOGS, reviewActions };

// Browser startup, guarded so importing this module under Node (tests)
// has no side effects: it runs only where the assistant mount exists.
const mountEl = typeof document !== "undefined" ? document.querySelector("#agent-app") : null;
if (mountEl) {
const { engine } = await boot("#agent-app", { originUrl: new URL("./", document.baseURI).href });
engine.onActionConfirm = reviewActions;

// Status line under the assistant: the router in use, and the note that
// irreversible actions need a confirmation.
const status = document.querySelector("#assistant-status");
function updateStatus() {
  if (!status) return;
  const profile = engine.profile;
  status.textContent = profile
    ? `Running on ${profile.model} at ${profile.baseUrl} with your key - it stays in this browser and goes only to that provider. Refill requests and bookings always ask you first.`
    : "Running on the built-in demo planner in your browser - no key, no account, nothing leaves this page. Add your own AI key under AI model settings to run the agents on a real model. Refill requests and bookings always ask you first.";
}
updateStatus();
engine.on(() => updateStatus());

// Replace the generic first message with the product greeting, and wire
// the suggestion chips to the chat input.
const msgs = document.querySelector("#cl-msgs");
if (msgs?.firstElementChild) msgs.firstElementChild.innerHTML = "";
const greeting = document.createElement("div");
greeting.className = "cl-msg bot";
greeting.textContent = GREETING;
msgs?.prepend(greeting);

document.querySelectorAll("[data-sample]").forEach((chip) => {
  chip.addEventListener("click", () => {
    const input = document.querySelector("#cl-input");
    const form = document.querySelector("#cl-form");
    if (!input || !form) return;
    input.value = chip.dataset.sample;
    form.requestSubmit();
  });
});
}
