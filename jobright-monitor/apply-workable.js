// Workable's application forms (apply.workable.com) on the form engine
// (content-apply-kit.js).
//
// The engine reads and fills these forms by itself: the phone box with its
// country picker, the dropdowns, the YES/NO radios Workable draws over its
// own hidden ones, the resume that uploads as soon as it is in. What only
// Workable knows is said here:
//   - a posting that has closed sends you back to the company's job list
//     with ?not_found=true, and nothing on that page says so;
//   - after submitting, the page says "Your application has been submitted
//     successfully." (Workable's own words, the same for every employer).
// Workable holds Submit disabled for a moment after the form shows; the engine
// waits for it. Its Cloudflare check runs unseen; if it ever asks for a check,
// the check shows on the page and the job goes to Needs you.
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
  const hasForm = (doc) => !!doc.querySelector('form[data-ui="application-form"]');
  const DONE = /your application has been submitted successfully/i;

  Kit.use({
    name: "workable",
    hosts: ["apply.workable.com"],

    // /<company>/?not_found=true, with no form: the posting asked for is gone.
    closed(doc) {
      const url = urlOf(doc);
      if (!url || url.searchParams.get("not_found") !== "true" || hasForm(doc)) return null;
      return url.pathname.split("/").filter(Boolean).length <= 1
        ? "the posting is no longer open (Workable went back to the job list)"
        : null;
    },

    confirmation(doc) {
      if (hasForm(doc)) return null;
      const m = Kit.textOf(doc.body).match(DONE);
      return m ? m[0] : null;
    }
  });
})();
