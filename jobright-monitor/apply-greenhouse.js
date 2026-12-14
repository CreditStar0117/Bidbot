// Greenhouse's application forms — job-boards.greenhouse.io, the older
// boards.greenhouse.io, their EU hosts, and the same forms embedded in an
// employer's page — on the form engine (content-apply-kit.js).
//
// The engine reads and fills these forms by itself: React-Select dropdowns,
// the "Country" dial-code picker beside the phone, the location box, the
// "Attach" file fields that upload as soon as a file is in. What only
// Greenhouse knows is said here:
//   - a posting that has closed sends you back to the company's board with
//     ?error=true, and the notice that says so is gone a moment later;
//   - the page after submitting ends in /confirmation.
(() => {
  const Kit = globalThis.BidbotApplyKit;
  if (!Kit) return;

  const urlOf = (doc) => {
    try {
      return new URL(doc.baseURI);
    } catch {
      return null;
    }
  };
  const hasForm = (doc) => !!doc.querySelector("#application-form, #application_form, form[action*='applications']");

  Kit.use({
    name: "greenhouse",
    hosts: ["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io"],

    // /<board>?error=true with no form: the posting asked for is gone.
    closed(doc) {
      const url = urlOf(doc);
      if (!url || url.searchParams.get("error") !== "true" || hasForm(doc)) return null;
      return url.pathname.split("/").filter(Boolean).length <= 1
        ? "the posting is no longer open (Greenhouse went back to the job board with an error)"
        : null;
    },

    // …/jobs/<id>/confirmation, or the embed's confirmation, with its heading.
    confirmation(doc) {
      const url = urlOf(doc);
      if (!url || !/\/confirmation\/?$/.test(url.pathname) || hasForm(doc)) return null;
      const heading = [...doc.querySelectorAll("h1, h2")].map((h) => Kit.squash(h.textContent)).find(Boolean);
      return heading || "Greenhouse's confirmation page";
    }
  });
})();
