// The reads CareLoop shares with other agent sites through the bridge.
//
// The bridge frame has no page, so this module uses care-data.js directly -
// the site's published data and rules with a fresh store, never the page's
// live state. It registers exactly one read, get_services_info, which
// returns only facts the public page already shows: what CareLoop does,
// the clinic services it can book, addresses and hours, and what it cannot
// do. Nothing about the family's records is shared, so the read is open to
// every caller.
import { servicesInfo } from "../care-data.js";

export function registerActions(actions) {
  actions.register({
    name: "get_services_info",
    description: "Read CareLoop's public facts only: what the site does, the clinic services it can book, clinic and pharmacy addresses and hours, how booking and confirmation work, and what it cannot do. It returns nothing about the family's records.",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: () => servicesInfo(),
  });
}
