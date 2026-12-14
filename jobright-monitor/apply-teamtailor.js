// Teamtailor's career sites (<company>.teamtailor.com) on the form engine
// (content-apply-kit.js).
//
// The engine reads and fills the form by itself: the radios under their
// legends, the phone box with its country picker, the resume and the
// consent box; the "Required" Teamtailor says to screen readers beside its
// "*" reads as the mark it is. What only Teamtailor knows is said here:
//   - a posting's "Apply for this job" opens the form over the page, loaded
//     from /jobs/<id>/applications/new; the locator goes to that page
//     instead, where the form stands on its own;
//   - a posting that is gone shows "The page you were looking for doesn't
//     exist." (one that has closed says "This position is no longer active",
//     which the engine knows).
// What the page says after submitting was not seen (nothing is sent to try);
// the engine's general reading of a confirmation applies.
(() => {
  const Kit = globalThis.BidbotApplyKit;
  if (!Kit) return;

  const form = (doc) => doc.querySelector("form#job-application-form");
  const GONE = /the page you were looking for doesn['’]t exist/i;

  const mine = Kit.use({
    name: "teamtailor",
    hosts: ["teamtailor.com"],

    closed(doc) {
      if (form(doc)) return null;
      const heading = [...doc.querySelectorAll("h1, h2")].find((h) => GONE.test(Kit.textOf(h)));
      return heading ? `the posting no longer exists (Teamtailor: "${Kit.textOf(heading)}")` : null;
    }
  });

  // The posting's own way to its form, for applylink.js.
  const Link = globalThis.BidbotApplyLink;
  if (mine && Link && !Link.board) {
    Link.board = (doc) => {
      if (form(doc)) return null;
      const frame = doc.querySelector("turbo-frame#application_form[src]");
      if (!frame) return null;
      try {
        return { kind: "link", url: new URL(frame.getAttribute("src"), doc.baseURI).href, label: "Apply for this job" };
      } catch {
        return null;
      }
    };
  }
})();
