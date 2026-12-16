// Recruitee's career sites (<company>.recruitee.com) on the form engine
// (content-apply-kit.js).
//
// The engine reads and fills the form by itself: the name, email and phone,
// the CV, the questions with their "*". What only Recruitee knows is said
// here:
//   - the form waits, hidden, in a tab of the posting (/o/<job>); its own
//     page is /o/<job>/c/new, where the locator goes;
//   - a question answered by a video has a recorder (Ziggeo) whose own file
//     boxes are not the question; the question is the hidden box under its
//     label, filled by the recorder. It is the person's to record, in the
//     tab: BidBot never fills it, and a required one goes to Needs you;
//   - after submitting, the success tab shows (/o/<job>/applied): "All
//     done!" / "Your application has been successfully submitted!" unless
//     the employer wrote their own words;
//   - an application already on file is turned away in its own tab: "You've
//     already applied for this job" (or "…to our company");
//   - a posting that is gone says "We couldn't find this job", which the
//     engine knows.
// The "Apply with Indeed" button on some forms is never pressed.
(() => {
  const Kit = globalThis.BidbotApplyKit;
  if (!Kit) return;

  const RECORDER = '[data-selector="video-recorder-container"]';
  const panel = (doc, name) => {
    const el = doc.querySelector(`[role="tabpanel"][id$="-content-offer-${name}"]`);
    return el && Kit.shown(el) ? el : null;
  };
  const formShown = (doc) => {
    const form = doc.querySelector("form#offer-application-form");
    return !!form && !Kit.switchedOff(form);
  };

  // The hidden box a video question's recorder fills, under the question's
  // label, in a form that shows. It is there before the recorder loads (the
  // recorder draws itself into the same place later); Recruitee's other
  // questions are boxes and choices the person could type or tick.
  function videoAnswer(el) {
    if (el.tagName !== "INPUT" || el.getAttribute("aria-hidden") !== "true") return false;
    if (!/^input-candidate\.openQuestionAnswers\./.test(el.id || "")) return false;
    const form = el.form || el.closest("form");
    return !!form && !Kit.switchedOff(form);
  }

  const mine = Kit.use({
    name: "recruitee",
    hosts: ["recruitee.com"],

    ignore: (el) => !!el.closest(RECORDER),
    include: videoAnswer,
    kindOf: (el) => (videoAnswer(el) ? ["file", "video"] : null),

    confirmation(doc) {
      const done = panel(doc, "application-success");
      return done ? Kit.textOf(done).slice(0, 200) || "the success page" : null;
    },

    alreadyApplied(doc) {
      const turned = panel(doc, "application-rate-limited");
      if (!turned) return null;
      const heading = turned.querySelector("h1, h2, h3");
      return Kit.textOf(heading || turned).slice(0, 160) || "an application is already on file";
    }
  });

  // The posting's own way to its form, for applylink.js: its page, not the
  // tab (the first "Apply" is a tab a click does not open).
  const Link = globalThis.BidbotApplyLink;
  if (mine && Link && !Link.board) {
    Link.board = (doc) => {
      if (formShown(doc)) return null;
      const url = (() => {
        try {
          return new URL(doc.baseURI);
        } catch {
          return null;
        }
      })();
      const m = url?.pathname.match(/^(.*\/o\/[^/]+)\/?$/);
      if (!m || !doc.querySelector('[data-cy="apply-button"], form#offer-application-form')) return null;
      return { kind: "link", url: `${url.origin}${m[1]}/c/new`, label: "Apply" };
    };
  }
})();
