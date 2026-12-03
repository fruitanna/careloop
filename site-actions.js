// Registers CareLoop's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the
// names in "actions.agentTools" become model tools, called website_<name>.
//
// Each action wraps a method on App.page, the page object script.js
// exports, so the assistant and the page's own buttons share one set of
// rules. This module imports script.js by the same URL index.html loads it
// from, so both use the same page state.
import { App } from "./script.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.getCareStateAction());
    actions.register(SiteActions.getServicesInfoAction());
    actions.register(SiteActions.checkMedicationSafetyAction());
    actions.register(SiteActions.findAppointmentSlotsAction());
    actions.register(SiteActions.buildShoppingListAction());
    actions.register(SiteActions.addPlanTaskAction());
    actions.register(SiteActions.requestRefillAction());
    actions.register(SiteActions.bookAppointmentAction());
  }

  static getCareStateAction() {
    return {
      name: "get_care_state",
      description: "Read the whole care state: today's date, Margaret's profile (conditions, allergies, diet), every medicine with dose times, tablets left, run-out date and refill status, all booked appointments, the care plan tasks, the shopping list if one was built, the household stock levels, and the page's facts (pharmacy and clinic addresses, phones and hours, what CareLoop cannot do, and the partner site's name and link). Call it before answering about any of these, and again in each turn that needs it: the visitor can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static getServicesInfoAction() {
    return {
      name: "get_services_info",
      description: "Read CareLoop's public facts only: what the site does, the clinic services it can book, clinic and pharmacy addresses and hours, how booking and confirmation work, and what it cannot do. It returns nothing about the family's records. This is also the one read other agent sites may call through the bridge.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.servicesInfo(),
    };
  }

  static checkMedicationSafetyAction() {
    return {
      name: "check_medication_safety",
      description: "Check one medicine, food or drink (for example ibuprofen, aspirin, grapefruit, alcohol) against Margaret's current medication list using CareLoop's own interaction table. Returns the matches with severity and plain-language notes, or says the table lists none. The table is a small educational subset, never a guarantee. Call it whenever the visitor asks whether Margaret can take, eat or drink something alongside her medicines.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["medication"],
        properties: {
          medication: {
            type: "string", minLength: 2, maxLength: 60,
            description: "The medicine, food or drink the visitor named, such as ibuprofen.",
          },
        },
      },
      execute: (args) => App.page.checkMedication(args),
    };
  }

  static findAppointmentSlotsAction() {
    return {
      name: "find_appointment_slots",
      description: "Find open appointment slots for one clinic service over the next 7 days, leaving out taken slots and anything that clashes with Margaret's existing appointments. Returns dates in YYYY-MM-DD form with their weekday, times and the clinician. Call it before offering or booking any appointment; offer the visitor the slots it returns, never invented ones.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["service"],
        properties: {
          service: {
            type: "string",
            enum: App.page.serviceIds(),
            description: "The service id from website_get_care_state.",
          },
          preference: {
            type: "string",
            enum: ["morning", "afternoon"],
            description: "Only when the visitor asked for mornings or afternoons.",
          },
        },
      },
      execute: (args) => App.page.findAppointmentSlots(args),
    };
  }

  static buildShoppingListAction() {
    return {
      name: "build_shopping_list",
      description: "Call it only when the visitor asks for the shopping list. Builds the week's shopping list on the page from the household stock that is low or run out, split between groceries and the pharmacy, with Margaret's dietary rules applied. Returns the list. Does not order or buy anything.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.buildShoppingList(),
    };
  }

  static addPlanTaskAction() {
    return {
      name: "add_plan_task",
      description: "Call it only when the visitor asks to add or arrange something on the care plan, such as a ride, a visit or a phone call. Adds one task to the visible care plan board with a date, an optional time and who owns it. Returns the task. The visitor can remove it on the page.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["title", "date"],
        properties: {
          title: { type: "string", minLength: 3, maxLength: 140, description: "What needs doing, in the visitor's words." },
          date: { type: "string", format: "date", description: "The day, as YYYY-MM-DD, from website_get_care_state's dates." },
          time: { type: "string", maxLength: 5, description: "Optional time of day as HH:MM on a 24-hour clock." },
          owner: { type: "string", maxLength: 40, description: "Who does it: a family member's name from the profile, or Family." },
        },
      },
      execute: (args) => App.page.addPlanTask(args),
    };
  }

  static requestRefillAction() {
    return {
      name: "request_refill",
      description: "Request a refill of one medicine from Hartley Pharmacy. Call it only when the visitor asks. In the turn you call it, first call website_get_care_state and wait for its result: this needs its current version, and results from earlier turns are not kept. The browser asks the visitor to confirm before anything is sent. The pharmacy accepts a refill only when the medicine runs out within 14 days, and refuses a medicine whose refill was already requested. Returns the receipt with the ready date and reference. Demo only: no pharmacy is contacted.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["medicationId", "expectedVersion"],
        properties: {
          medicationId: {
            type: "string",
            enum: App.page.catalogIds(),
            description: "Medicine id from website_get_care_state.",
          },
          expectedVersion: {
            type: "integer", minimum: 0,
            description: "The latest care-state version in this turn: from website_get_care_state, or from a change made after that read.",
          },
        },
      },
      execute: (args) => App.page.requestRefill(args),
    };
  }

  static bookAppointmentAction() {
    return {
      name: "book_appointment",
      description: "Book one clinic appointment in a slot that website_find_appointment_slots returned and the visitor picked. Call it only when the visitor asks, and only with a date and time from that result. In the turn you call it, first call website_get_care_state and wait for its result: this needs its current version. The browser asks the visitor to confirm before anything is booked. Returns the booking with its reference. Demo only: no clinic is contacted.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["service", "date", "time", "expectedVersion"],
        properties: {
          service: {
            type: "string",
            enum: App.page.serviceIds(),
            description: "The service id from website_get_care_state.",
          },
          date: { type: "string", format: "date", description: "The slot's date, as YYYY-MM-DD, from website_find_appointment_slots." },
          time: { type: "string", maxLength: 5, description: "The slot's time as HH:MM, from website_find_appointment_slots." },
          expectedVersion: {
            type: "integer", minimum: 0,
            description: "The latest care-state version in this turn: from website_get_care_state, or from a change made after that read.",
          },
        },
      },
      execute: (args) => App.page.bookAppointment(args),
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
