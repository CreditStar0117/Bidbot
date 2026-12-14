// Lever's application forms (jobs.lever.co and its EU host) on the form
// engine (content-apply-kit.js).
//
// The engine reads and fills the rest of the form by itself. What only Lever
// knows is said here:
//   - "Current location" is a box with Lever's own suggestions. A suggestion
//     must be picked: it fills the hidden selectedLocation field, and a box
//     left with its list open is emptied by Lever as soon as it loses focus;
//   - the page after submitting ends in /thanks.
// Lever runs an invisible hCaptcha when the form is submitted. If it asks
// for a check, the check shows on the page and the job goes to Needs you.
(() => {
  const Kit = globalThis.BidbotApplyKit;
  if (!Kit) return;

  const LOCATION = "#location-input, input.location-input";

  async function setLocation(entry, value, { press, typeValue, waitFor, settle, result }) {
    const el = entry.el;
    const doc = el.ownerDocument;
    const city = Kit.squash(value?.city ?? value);
    const country = Kit.squash(value?.country ?? "");
    const has = (o, s) => !s || Kit.fold(Kit.textOf(o)).includes(Kit.fold(s));
    const suggestions = () => [...doc.querySelectorAll(".dropdown-location")].filter(Kit.shown);
    typeValue(el, city);
    const option =
      (await waitFor(() => suggestions().find((o) => has(o, city) && has(o, country)) || null, 6000)) ||
      suggestions().find((o) => has(o, city)) ||
      null;
    if (option) {
      press(option);
      await settle(150);
    }
    const chosen = doc.getElementById("selected-location")?.value || "";
    const kept = !!option && !!chosen && Kit.fold(el.value).includes(Kit.fold(city));
    return result(entry, kept, option ? {} : { error: `Lever has no suggestion for "${city}"` });
  }

  Kit.use({
    name: "lever",
    hosts: ["jobs.lever.co", "jobs.eu.lever.co"],

    kindOf(el) {
      return el.matches?.(LOCATION) ? ["location", "lever-location"] : null;
    },

    setters: { "lever-location": setLocation },

    // …/<company>/<posting>/thanks
    confirmation(doc) {
      let url = null;
      try {
        url = new URL(doc.baseURI);
      } catch {}
      if (!url || !/\/thanks\/?$/.test(url.pathname) || doc.querySelector("#application-form, form[action*='/apply']")) return null;
      const message = doc.querySelector("[data-qa='msg-submit-success'], .confirmation-message h3, .confirmation-message");
      return Kit.squash(message?.textContent) || "Lever's confirmation page";
    }
  });
})();
