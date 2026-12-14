// Ashby's application forms (jobs.ashbyhq.com, and the same forms embedded in
// an employer's page) on the form engine (content-apply-kit.js).
//
// The engine reads and fills these forms by itself. What only Ashby knows is
// said here:
//   - "Autofill from resume" at the top is a second file box: a resume put in
//     it is read by Ashby and written over the answers. It is left alone; the
//     resume goes in the form's own Resume field;
//   - a group of checkboxes ("Which ethnicity(ies) do you identify with?") is
//     one question, though each box carries a name of its own;
//   - the location field (whatever its label asks) takes a place from Ashby's
//     own suggestions;
//   - after submitting, the form gives way to a success box on the same page.
//     Its words are the employer's own, so the box is what is looked for.
// Ashby runs an invisible reCAPTCHA when the form is submitted. If it asks
// for a check, the check shows on the page and the job goes to Needs you.
(() => {
  const Kit = globalThis.BidbotApplyKit;
  if (!Kit) return;

  const AUTOFILL = ".ashby-application-form-autofill-input-root, .ashby-application-form-autofill-pane";
  const LOCATION = '[data-field-path="_systemfield_location"]';

  Kit.use({
    name: "ashby",
    hosts: ["jobs.ashbyhq.com"],

    ignore(el) {
      return !!el.closest?.(AUTOFILL);
    },

    // The fieldset of a checkbox group, headed by its question.
    groupOf(el) {
      if (el.type !== "checkbox") return null;
      const fieldset = el.closest("fieldset");
      if (!fieldset || !fieldset.querySelector(":scope > label")) return null;
      return fieldset.querySelectorAll('input[type="checkbox"]').length > 1 ? fieldset : null;
    },

    kindOf(el) {
      return el.getAttribute?.("role") === "combobox" && el.closest(LOCATION) ? ["location", "combobox"] : null;
    },

    confirmation(doc) {
      const box = [...doc.querySelectorAll(".ashby-application-form-success-container")].find(Kit.shown);
      return box ? Kit.textOf(box) || "Ashby's success message" : null;
    }
  });
})();
