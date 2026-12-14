// The form engine every application page runs, as content-eu-kit.js is for
// the EU boards: globalThis.BidbotApplyKit.
//
// It reads a form — every field, the question each asks, which are required,
// what kind of field each is, the step buttons, the validation messages, the
// confirmation, and what kind of page this is (a sign-in, a challenge, an
// "already applied" notice…) — and it sets values the way the page expects,
// reading each one back. A value the page did not keep counts as unfilled.
//
// It decides nothing. Every answer comes from the worker (the answer engine);
// this file only reads and sets. It presses a step button only when the
// worker says so, presses submit only when told to submit, and never touches
// a challenge: a page that wants a person gets reported, not worked around.
//
// Loaded in every frame of an application tab (an ATS form is often an iframe
// on the employer's page), after pagecheck.js and before any site adapter. An
// adapter (apply-<site>.js) calls BidbotApplyKit.use({ ... }) to override only
// what the engine cannot guess: the form root, its steps, a widget with its
// own behaviour, its confirmation, its "already applied" and "closed" pages,
// a field to leave alone (ignore), a control the page hides that still stands
// for a question (include: Recruitee's video answer) and a group of
// checkboxes that are one question (groupOf).

(() => {
  if (globalThis.BidbotApplyKit) return;

  const Check = globalThis.BidbotPageCheck || null;
  let adapter = null;

  // -------------------------------------------------------------------------
  // Text
  // -------------------------------------------------------------------------

  const squash = (s) =>
    String(s ?? "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const fold = (s) =>
    squash(s)
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase();
  const textOf = (el) => squash(el?.innerText ?? el?.textContent ?? "");

  // A page's words for matching phrases: text node by text node with a space
  // between, so "Password" in one element and "Sign in" in the next do not run
  // together. Hidden elements, scripts and styles are left out.
  function wordsOf(root, max = 20000) {
    if (!root) return "";
    const parts = [];
    let length = 0;
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
        return node.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
    for (let node = walker.nextNode(); node && length < max; node = walker.nextNode()) {
      if (!shown(node.parentElement)) continue;
      parts.push(node.data);
      length += node.data.length + 1;
    }
    return squash(parts.join(" ")).slice(0, max);
  }
  const same = (a, b) => fold(a) === fold(b);

  function shown(el) {
    if (!el?.isConnected) return false;
    if (Check?.visible) return Check.visible(el);
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  }

  // In a part of the page that is switched off (display: none on it or
  // around it, as a closed tab is): not a form that fades in, or one laid
  // out with display: contents.
  function switchedOff(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (getComputedStyle(n).display === "none") return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Waiting — on the page changing, not on fixed delays: an application
  // window in the background has its timers slowed, its DOM changes are not.
  // -------------------------------------------------------------------------

  function waitFor(test, ms = 4000) {
    return new Promise((resolve) => {
      let finished = false;
      let observer = null;
      let poll = null;
      let timer = null;
      const finish = (value) => {
        if (finished) return;
        finished = true;
        observer?.disconnect();
        clearInterval(poll);
        clearTimeout(timer);
        resolve(value);
      };
      const check = () => {
        try {
          const value = test();
          if (value) finish(value);
        } catch {
          // the page is mid-render; the next change asks again
        }
      };
      observer = new MutationObserver(check);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      poll = setInterval(check, 100);
      timer = setTimeout(() => finish(null), ms);
      check();
    });
  }

  // Lets the page's own handlers and a framework's re-render run first.
  const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

  // -------------------------------------------------------------------------
  // Events the page listens for
  // -------------------------------------------------------------------------

  // The prototype's setter: a framework that wraps an element's own `value`
  // (React's value tracker) would otherwise see nothing change.
  function nativeSetter(el) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    return Object.getOwnPropertyDescriptor(proto, "value").set;
  }

  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

  function key(el, k) {
    const init = { key: k, code: k, bubbles: true, cancelable: true, keyCode: k === "Escape" ? 27 : k === "ArrowDown" ? 40 : k === "Enter" ? 13 : 0 };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  // Focus, as a click gives it. In a tab that is not the focused window,
  // focus() moves the caret but fires no focus events, and widgets that track
  // focus (React-Select's isFocused) never notice: they get the events here.
  function focusOn(el) {
    if (!el?.focus) return;
    const doc = el.ownerDocument;
    if (doc.activeElement === el) return;
    let fired = false;
    const mark = () => (fired = true);
    el.addEventListener("focus", mark, { once: true });
    el.focus();
    el.removeEventListener("focus", mark);
    if (!fired && doc.activeElement === el) {
      el.dispatchEvent(new FocusEvent("focus"));
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    }
  }

  // Typed: the last key's keydown, the value through the element's own
  // setter, the input event, then the key's keyup. Some widgets start their
  // lookup on keydown (Lever's location box) or open their suggestions only
  // on keyup (Greenhouse's).
  function typeValue(el, value) {
    focusOn(el);
    const last = String(value ?? "").slice(-1);
    const stroke = last && {
      key: last,
      code: /[a-z]/i.test(last) ? `Key${last.toUpperCase()}` : /\d/.test(last) ? `Digit${last}` : last === " " ? "Space" : "Unidentified",
      bubbles: true,
      cancelable: true
    };
    if (stroke) el.dispatchEvent(new KeyboardEvent("keydown", stroke));
    nativeSetter(el).call(el, value);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    if (stroke) el.dispatchEvent(new KeyboardEvent("keyup", stroke));
    fire(el, "change");
  }

  // A whole press, the way a mouse makes one: libraries open menus on
  // mousedown and pick options on click.
  function press(el) {
    el.scrollIntoView?.({ block: "center" });
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerType: "mouse", isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", at));
    el.dispatchEvent(new PointerEvent("pointerup", { ...at, buttons: 0, pointerType: "mouse", isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { ...at, buttons: 0 }));
    el.click();
  }

  function leave(el) {
    el.blur?.();
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  }

  // -------------------------------------------------------------------------
  // Finding the fields
  // -------------------------------------------------------------------------

  const CANDIDATES =
    'input, select, textarea, [contenteditable="true"], [contenteditable=""], [role="combobox"], [role="radiogroup"], [aria-haspopup="listbox"]';
  const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "search"]);
  const LOCATION_Q = /\b(location|city|town|where (are|do) you (based|live|located)|current location|ora[sș]|localitate|loca[tț]ie)\b/i;
  const DATE_HINT = /\b(dd|mm)[./ -](dd|mm)[./ -](yyyy|yy)\b|\byyyy[./ -]mm[./ -]dd\b/i;

  let counter = 0;
  const idOf = (el) => el.dataset.bidbotField || (el.dataset.bidbotField = `f${++counter}`);

  // id -> what a setter needs: the element, its kind and widget, the
  // choices of a group.
  const registry = new Map();

  function countFields(root) {
    return [...root.querySelectorAll(CANDIDATES)].filter(eligible).length;
  }

  // The form being filled: the adapter's, else the <form> holding a file
  // input, else the <form> with the most fields, else the page.
  function formRoot(doc = document) {
    const own = adapter?.formRoot?.(doc);
    if (own) return own;
    const forms = [...doc.querySelectorAll("form")]
      .map((form) => [form, countFields(form)])
      .filter(([, n]) => n > 0);
    const withFile = forms.filter(([form]) => form.querySelector('input[type="file"]'));
    const pool = withFile.length ? withFile : forms;
    pool.sort((a, b) => b[1] - a[1]);
    return pool[0]?.[0] || doc.body;
  }

  function eligible(el) {
    if (el.disabled || el.closest("[data-bidbot-ignore]") || adapter?.ignore?.(el)) return false;
    if (adapter?.include?.(el)) return true;
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (SKIP_TYPES.has(type)) return false;
      // Usually hidden behind a styled button, so its own looks say nothing;
      // but a form that is itself hidden (Recruitee's form waits in a hidden
      // tab on the posting) is not the page's form yet.
      if (type === "file") {
        const form = el.form || el.closest("form");
        return !form || !switchedOff(form);
      }
      if (type === "radio" || type === "checkbox") return shown(el) || shown(labelOf(el));
    }
    if (tag === "select" && el.classList.contains("select2-hidden-accessible")) return true;
    if (el.getAttribute("aria-hidden") === "true") return false;
    // A combobox wrapper around its own text input is that input's field.
    if (tag !== "input" && el.getAttribute("role") === "combobox" && el.querySelector("input:not([type=hidden])")) return false;
    // A radiogroup of native radios is read from the radios.
    if (el.getAttribute("role") === "radiogroup" && el.querySelector('input[type="radio"]')) return false;
    return shown(el);
  }

  // The <label> of a control: label[for], else a wrapping one.
  function labelOf(el) {
    if (el.id) {
      const byFor = el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (byFor) return byFor;
    }
    return el.closest("label");
  }

  // A label's own words, without the options of a select inside it, and
  // without what the page hides in it ("Analyzing resume.", "No location
  // found") — read from the live label, where styles apply, not a copy.
  // A required mark spelled out in its own element (often for screen
  // readers only: Teamtailor's <span class="sr-only">Required</span> beside
  // its "*") reads as "*", so it leaves the question and marks it required.
  const NOT_WORDS = "select, option, textarea, input, [role=listbox], script, style";
  const REQUIRED_MARK = /^\(?\s*(required|obligatoriu|obligatorie|pflichtfeld|obligatoire)\s*\)?\.?$/i;
  function ownText(node) {
    if (!node) return "";
    const showing = shown(node);
    const parts = [];
    const marks = new Set();
    const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const parent = t.parentElement;
      if (!parent) continue;
      const skipped = parent.closest(NOT_WORDS);
      if (skipped && node.contains(skipped)) continue;
      if (showing && parent !== node && !shown(parent)) continue;
      if (parent !== node && REQUIRED_MARK.test(squash(parent.textContent))) {
        if (!marks.has(parent)) parts.push(" * ");
        marks.add(parent);
        continue;
      }
      parts.push(t.data);
    }
    return squash(parts.join(""));
  }

  const idsText = (doc, ids) =>
    squash(
      String(ids || "")
        .split(/\s+/)
        .map((id) => ownText(doc.getElementById(id)))
        .filter(Boolean)
        .join(" ")
    );

  // The nearest text before a control that belongs to no other control.
  function precedingText(el, root) {
    let node = el;
    for (let depth = 0; node && node !== root && depth < 6; depth++) {
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.matches(CANDIDATES) || sib.querySelector(CANDIDATES)) return "";
        const t = ownText(sib);
        if (t && t.length <= 300) return t;
      }
      node = node.parentElement;
    }
    return "";
  }

  // The words of the question, in the design's order: label[for], wrapping
  // label, aria-labelledby, aria-label, the fieldset's legend, the nearest
  // text before it, the placeholder, then name or id.
  // What a file input's own label often says, when the question ("Resume/CV",
  // "Cover letter") is on the group around it.
  const ACTION_LABEL = /^(attach|upload|browse|choose( a)? file|select( a)? file|add( a)? file|[iî]ncarc[aă]|ata[sș]eaz[aă])$/i;

  // A file field's label can end with its button's words ("Resume/CV ✱
  // ATTACH RESUME/CV" on Lever, "Resume Choose file" on Workable): after the
  // required mark, in capitals, or naming a file, they are not part of the
  // question.
  const ACTION_TAILS = [
    /(?<=[✱*])\s*(attach|upload|browse|choose|select|add)\b[^✱*]*$/i,
    /\s+(ATTACH|UPLOAD|BROWSE|CHOOSE|SELECT|ADD)\b[^a-z✱*]*$/,
    /\s+(choose|select|upload|add|attach)( an?| your)? files?( or drag and drop( it)?( here)?)?$/i
  ];

  function rawQuestion(el, root) {
    const own = labelQuestion(el, root);
    if ((el.getAttribute("type") || "").toLowerCase() !== "file") return own;
    if (ACTION_LABEL.test(cleanQuestion(own))) {
      const group = el.closest('[role="group"], fieldset');
      const named = group ? groupQuestion(group, root) : "";
      if (named && !ACTION_LABEL.test(cleanQuestion(named))) return named;
    }
    const trimmed = ACTION_TAILS.reduce((q, tail) => q.replace(tail, ""), own);
    return trimmed.replace(/[✱*\s]/g, "") ? trimmed : own;
  }

  function labelQuestion(el, root) {
    const doc = el.ownerDocument;
    if (el.id) {
      const byFor = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (byFor && ownText(byFor)) return ownText(byFor);
    }
    const wrap = el.closest("label");
    if (wrap && ownText(wrap)) return ownText(wrap);
    const by = idsText(doc, el.getAttribute("aria-labelledby"));
    if (by) return by;
    const aria = squash(el.getAttribute("aria-label"));
    if (aria) return aria;
    const titled = fieldsetTitle(el.closest("fieldset"));
    if (titled) return titled;
    const orphan = orphanLabel(el, root);
    if (orphan) return orphan;
    const before = precedingText(el, root);
    if (before) return before;
    if (el.getAttribute("placeholder")) return squash(el.getAttribute("placeholder"));
    return squash(el.getAttribute("name") || el.id || "");
  }

  // A fieldset's title: its legend, else a <label> heading it that labels no
  // control (Ashby heads each group of radios or checkboxes so).
  function fieldsetTitle(fieldset) {
    if (!fieldset) return "";
    const legend = fieldset.querySelector("legend");
    if (legend && ownText(legend)) return ownText(legend);
    const heading = fieldset.querySelector(":scope > label");
    return heading && !heading.control ? ownText(heading) : "";
  }

  // A <label> that labels nothing — its for= names no element — in the small
  // box that holds this one field: the field's own label, when the page has
  // left the input without the id it points to (Ashby's location box).
  function orphanLabel(el, root) {
    for (let box = el.parentElement, depth = 0; box && box !== root && depth < 4; box = box.parentElement, depth++) {
      const others = [...box.querySelectorAll(CANDIDATES)].filter((c) => c !== el && !c.contains(el) && !el.contains(c) && eligible(c));
      if (others.length) return "";
      const label = [...box.querySelectorAll("label")].find((l) => !l.control && !l.querySelector(CANDIDATES) && ownText(l));
      if (label) return ownText(label);
    }
    return "";
  }

  // A group's question: its legend or ARIA name, else the text before it.
  function groupQuestion(container, root) {
    const doc = container.ownerDocument;
    const titled = fieldsetTitle(container.closest("fieldset"));
    if (titled) return titled;
    const by = idsText(doc, container.getAttribute?.("aria-labelledby"));
    if (by) return by;
    const aria = squash(container.getAttribute?.("aria-label"));
    if (aria) return aria;
    return precedingText(container, root);
  }

  const cleanQuestion = (raw) =>
    squash(
      String(raw || "")
        .replace(/\*/g, " ")
        .replace(/\((required|optional|obligatoriu|op[tț]ional)\)/gi, " ")
        .replace(/[:\s]+$/, "")
    );

  const askedRequired = (raw) => /\*/.test(raw || "") || /\((required|obligatoriu)\)/i.test(raw || "");

  // The smallest element holding every control of a group.
  function commonAncestor(els) {
    let node = els[0]?.parentElement;
    while (node && !els.every((e) => node.contains(e))) node = node.parentElement;
    return node;
  }

  function choiceLabel(input) {
    const label = labelOf(input);
    const t = label ? ownText(label) : "";
    if (t) return t;
    const aria = squash(input.getAttribute("aria-label"));
    if (aria) return aria;
    const next = input.nextSibling;
    return squash(next?.textContent || input.value || "");
  }

  // React-Select's root: the parent of its "control" box.
  const reactSelectRoot = (el) => {
    const control = el.closest('[class*="control"]');
    return control && /(^|[\s_-])(select__control|[\w-]*-control)(\s|$)/.test(control.className) ? control.parentElement : null;
  };

  function widgetOf(el) {
    if (el.closest(".MuiAutocomplete-root")) return "mui";
    if (reactSelectRoot(el)) return "react-select";
    return "combobox";
  }

  function phoneWidget(el) {
    if (el.closest(".iti, .intl-tel-input")) return "intl-tel-input";
    return null;
  }

  function kindOf(el, question) {
    const own = adapter?.kindOf?.(el, question);
    if (own) return own;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (tag === "select") return el.classList.contains("select2-hidden-accessible") ? ["dropdown", "select2"] : ["select", null];
    if (tag === "textarea") return ["textarea", null];
    if (tag !== "input" && el.getAttribute("role") === "radiogroup") return ["radio", "aria"];
    if (tag !== "input" && el.isContentEditable && el.getAttribute("role") !== "combobox") return ["richtext", null];
    if (tag !== "input") return ["dropdown", "listbox"];
    if (type === "file") return ["file", null];
    if (type === "radio") return ["radio", null];
    if (type === "checkbox") return ["checkbox", null];
    const auto = (el.getAttribute("aria-autocomplete") || "").toLowerCase();
    if (el.getAttribute("role") === "combobox" || auto === "list" || auto === "both") {
      return [LOCATION_Q.test(question) ? "location" : "dropdown", widgetOf(el)];
    }
    if (type === "tel" || phoneWidget(el)) return ["phone", phoneWidget(el)];
    if (type === "email") return ["email", null];
    if (type === "number") return ["number", null];
    if (type === "date") return ["date", "native"];
    if (DATE_HINT.test(el.getAttribute("placeholder") || "")) return ["date", "text"];
    return ["text", null];
  }

  function selectOptions(select) {
    return [...select.options]
      .filter((o, i) => !(i === 0 && (o.value === "" || o.disabled)) && !o.hidden)
      .map((o) => squash(o.text));
  }

  function describe(entry) {
    const { el, kind, widget, question, raw, choices } = entry;
    const out = {
      id: entry.id,
      kind,
      widget: widget || null,
      question,
      required: entry.required,
      name: el.getAttribute?.("name") || null
    };
    if (kind === "select" || widget === "select2") out.options = selectOptions(el);
    if (choices) out.options = choices.map((c) => c.label);
    if (el.maxLength > 0 && el.maxLength < 100000) out.maxLength = el.maxLength;
    if (kind === "file") {
      out.accept = el.getAttribute("accept") || "";
      out.multiple = !!el.multiple;
    }
    if (kind === "date") out.format = el.getAttribute("placeholder") || (widget === "native" ? "yyyy-mm-dd" : "");
    if (kind === "checkbox") out.checked = !!el.checked;
    const value = currentValue(entry);
    if (value) out.value = value;
    out.raw = raw;
    return out;
  }

  // Every field of the form, in page order.
  // A native <select> of dial codes ("🇷🇴 +40") beside a telephone input, in
  // the same group: the phone field's own country picker, set with it.
  const DIAL = /\+\s?\d{1,4}\b/;
  function dialPickerOf(input) {
    const group = input.closest('.input-group, fieldset, [class*="phone" i]') || input.parentElement;
    const select = group?.querySelector("select");
    if (!select || select === input) return null;
    const opts = [...select.options].filter((o) => squash(o.textContent));
    if (opts.length < 2 || opts.filter((o) => DIAL.test(o.textContent)).length < opts.length * 0.6) return null;
    return select;
  }
  function isDialPicker(select, root) {
    const group = select.closest('.input-group, fieldset, [class*="phone" i]') || select.parentElement;
    const tel = group?.querySelector('input[type="tel"]');
    return !!tel && root.contains(tel) && dialPickerOf(tel) === select;
  }

  // A dial-code picker that is a combobox (React-Select and the like) in the
  // phone's own small group, named for the country or the code: Greenhouse's
  // "Country" beside its phone box, whose options read "Romania +40". Its
  // options show only when it is open, so it is known by where it is.
  const DIAL_LABEL = /\b(country|code|prefix|dial|tara)\b/i;
  const combosIn = (group, except) =>
    [...group.querySelectorAll('input[role="combobox"], [role="combobox"]:not(input)')].filter(
      (c) => c !== except && !c.closest(".iti, .intl-tel-input")
    );
  function comboDialPickerOf(input) {
    for (let group = input.parentElement, depth = 0; group && depth < 6; group = group.parentElement, depth++) {
      if (!group.matches('fieldset, [class*="phone" i]')) continue;
      const combos = combosIn(group, input);
      if (!combos.length) continue;
      const fields = [...group.querySelectorAll(CANDIDATES)].filter((c) => !c.closest(".iti, .intl-tel-input") || c === input);
      if (combos.length !== 1 || fields.length > 3) return null;
      return DIAL_LABEL.test(cleanQuestion(labelQuestion(combos[0], group))) ? combos[0] : null;
    }
    return null;
  }
  function isComboDialPicker(el, root) {
    const group = el.closest("fieldset") || el.closest('[class*="phone" i]');
    const tel = group?.querySelector('input[type="tel"]');
    return !!tel && root.contains(tel) && comboDialPickerOf(tel) === el;
  }

  function discover(root = formRoot()) {
    registry.clear();
    const fields = [];
    const grouped = new Set();

    for (const el of root.querySelectorAll(CANDIDATES)) {
      if (grouped.has(el) || !eligible(el)) continue;
      if (el.tagName === "SELECT" && isDialPicker(el, root)) continue;
      if (el.getAttribute("role") === "combobox" && isComboDialPicker(el, root)) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || "").toLowerCase();

      // Radios by name, and checkboxes sharing a name: one question each. An
      // adapter can name the box of a group whose inputs have names of their
      // own (Ashby's checkboxes are each named for their option).
      const box = tag === "input" && (type === "radio" || type === "checkbox") ? adapter?.groupOf?.(el) || null : null;
      if (box || (tag === "input" && (type === "radio" || type === "checkbox") && el.name)) {
        const scope = el.form || root;
        const members = (box ? [...box.querySelectorAll(`input[type="${type}"]`)] : [...scope.querySelectorAll(`input[type="${type}"][name="${CSS.escape(el.name)}"]`)]).filter(eligible);
        if (type === "radio" || members.length > 1) {
          members.forEach((m) => grouped.add(m));
          const container = box || commonAncestor(members) || el.parentElement;
          const raw = groupQuestion(members.length > 1 ? container : el, root) || el.name;
          const entry = {
            id: idOf(el),
            el,
            kind: type === "radio" ? "radio" : "checkboxes",
            widget: null,
            raw,
            question: cleanQuestion(raw),
            required: members.some((m) => m.required || m.getAttribute("aria-required") === "true") || askedRequired(raw),
            choices: members.map((m) => ({ input: m, label: choiceLabel(m) }))
          };
          registry.set(entry.id, entry);
          fields.push(describe(entry));
          continue;
        }
      }

      const raw = el.getAttribute("role") === "radiogroup" ? groupQuestion(el, root) : rawQuestion(el, root);
      const question = cleanQuestion(raw);
      const [kind, widget] = kindOf(el, question);
      const entry = {
        id: idOf(el),
        el,
        kind,
        widget,
        raw,
        question,
        required: !!el.required || el.getAttribute("aria-required") === "true" || askedRequired(raw)
      };
      if (kind === "radio" && widget === "aria") {
        entry.choices = [...el.querySelectorAll('[role="radio"]')].map((r) => ({ input: r, label: textOf(r) || squash(r.getAttribute("aria-label")) }));
      }
      registry.set(entry.id, entry);
      fields.push(describe(entry));
    }
    return fields;
  }

  // -------------------------------------------------------------------------
  // What a field shows now
  // -------------------------------------------------------------------------

  function select2Shown(select) {
    const box = select.nextElementSibling?.classList?.contains("select2") ? select.nextElementSibling : select.parentElement?.querySelector(".select2-container");
    const rendered = box?.querySelector(".select2-selection__rendered");
    return rendered ? squash(rendered.getAttribute("title") || textOf(rendered)) : "";
  }

  function dropdownShown(entry) {
    const el = entry.el;
    if (entry.widget === "select2") return select2Shown(el);
    if (el.tagName === "INPUT") {
      if (entry.widget === "react-select") {
        const box = reactSelectRoot(el);
        const single = box?.querySelector('[class*="singleValue"], [class*="single-value"]');
        if (single) return textOf(single);
        const multi = [...(box?.querySelectorAll('[class*="multiValue"] [class*="label"], [class*="multi-value__label"]') || [])].map(textOf);
        return multi.join(", ");
      }
      return squash(el.value);
    }
    return textOf(el);
  }

  function currentValue(entry) {
    const el = entry.el;
    switch (entry.kind) {
      case "radio":
        return entry.choices?.find((c) => radioOn(c.input))?.label || "";
      case "checkboxes":
        return entry.choices?.filter((c) => c.input.checked).map((c) => c.label).join(", ") || "";
      case "checkbox":
        return "";
      case "select":
        return el.selectedIndex > 0 || (el.selectedIndex === 0 && el.options[0]?.value) ? squash(el.selectedOptions[0]?.text) : "";
      case "dropdown":
      case "location":
        return dropdownShown(entry);
      case "file":
        // A hidden box standing for an upload or a recording holds what the
        // page made of it.
        return el.files ? [...el.files].map((f) => f.name).join(", ") : squash(el.value);
      case "richtext":
        return textOf(el);
      default:
        return el.value ?? "";
    }
  }

  // -------------------------------------------------------------------------
  // Setters — each ends by reading the value back
  // -------------------------------------------------------------------------

  const result = (entry, kept, extra = {}) => ({ id: entry.id, kept: !!kept, shown: currentValue(entry), ...extra });

  async function setText(entry, value) {
    const el = entry.el;
    const text = String(value ?? "");
    typeValue(el, text);
    leave(el);
    await settle();
    const kept = entry.kind === "number" ? el.value !== "" && Number(el.value) === Number(text) : el.value === text;
    return result(entry, kept);
  }

  function formatDate(iso, format) {
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return String(iso);
    const [, y, mo, d] = m;
    const f = String(format || "").toLowerCase();
    const sep = (f.match(/[./ -]/) || ["/"])[0];
    if (/^dd[./ -]mm/.test(f)) return [d, mo, f.includes("yyyy") ? y : y.slice(2)].join(sep);
    if (/^mm[./ -]dd/.test(f)) return [mo, d, f.includes("yyyy") ? y : y.slice(2)].join(sep);
    return `${y}-${mo}-${d}`;
  }

  async function setDate(entry, value) {
    const el = entry.el;
    const text = entry.widget === "native" ? String(value) : formatDate(value, el.getAttribute("placeholder"));
    typeValue(el, text);
    leave(el);
    await settle();
    return result(entry, el.value === text);
  }

  async function setSelect(entry, value) {
    const el = entry.el;
    const option = [...el.options].find((o) => same(o.text, value)) || [...el.options].find((o) => o.value === String(value));
    if (!option) return result(entry, false, { error: `no option "${value}"` });
    focusOn(el);
    nativeSetter(el).call(el, option.value);
    fire(el, "input");
    fire(el, "change");
    leave(el);
    await settle();
    const now = entry.widget === "select2" ? select2Shown(el) : squash(el.selectedOptions[0]?.text);
    return result(entry, el.value === option.value && same(now, option.text));
  }

  // A native radio drawn inside an ARIA radio (Workable): the wrapper says
  // what the page holds; the native one can be left behind as it re-renders.
  const radioWrap = (input) => (input.tagName === "INPUT" ? input.closest('[role="radio"][aria-checked]') : null);
  function radioOn(input) {
    const wrap = radioWrap(input);
    if (wrap) return wrap.getAttribute("aria-checked") === "true";
    return input.checked || input.getAttribute("aria-checked") === "true";
  }

  async function setRadio(entry, value) {
    const choice = entry.choices.find((c) => same(c.label, value));
    if (!choice) return result(entry, false, { error: `no choice "${value}"` });
    const input = choice.input;
    if (!radioOn(input)) {
      if (input.tagName === "INPUT") input.click();
      else press(input);
    }
    await settle();
    return result(entry, radioOn(input));
  }

  async function setCheckbox(entry, value) {
    const el = entry.el;
    const want = value === true || /^(true|yes|on|1|da)$/i.test(String(value));
    if (el.checked !== want) el.click();
    await settle();
    return { ...result(entry, el.checked === want), checked: el.checked };
  }

  async function setCheckboxes(entry, value) {
    const wanted = (Array.isArray(value) ? value : String(value).split(/\s*,\s*/)).filter(Boolean);
    for (const c of entry.choices) {
      const on = wanted.some((w) => same(w, c.label));
      if (c.input.checked !== on) c.input.click();
    }
    await settle();
    const kept = entry.choices.every((c) => c.input.checked === wanted.some((w) => same(w, c.label)));
    return result(entry, kept);
  }

  // The options a custom dropdown shows now: its own listbox when it names
  // one, else any shown on the page (menus are often rendered at the end of
  // the body).
  function visibleOptions(entry) {
    const doc = entry.el.ownerDocument;
    const ids = [entry.el.getAttribute("aria-controls"), entry.el.getAttribute("aria-owns")].filter(Boolean);
    const lists = ids.map((id) => doc.getElementById(id)).filter(Boolean);
    const scope = lists.length ? lists : [doc];
    const found = [];
    for (const s of scope) {
      for (const o of s.querySelectorAll('[role="option"], [id*="-option-"], .select2-results__option, .pac-item')) {
        if (!found.includes(o) && shown(o) && o.getAttribute("aria-disabled") !== "true") found.push(o);
      }
    }
    return found;
  }

  function controlOf(entry) {
    const el = entry.el;
    if (entry.widget === "react-select") return reactSelectRoot(el)?.querySelector('[class*="control"]') || el;
    return el;
  }

  async function openDropdown(entry) {
    const el = entry.el;
    focusOn(el);
    const control = controlOf(entry);
    control.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    if (el.tagName !== "INPUT") el.click();
    let options = await waitFor(() => (visibleOptions(entry).length ? visibleOptions(entry) : null), 1500);
    if (!options) {
      key(el, "ArrowDown");
      options = await waitFor(() => (visibleOptions(entry).length ? visibleOptions(entry) : null), 1500);
    }
    return options || [];
  }

  // Escape where the menu listens — the control, what has focus, the open
  // list — and, for a menu over a backdrop, a press on the backdrop.
  async function closeDropdown(entry) {
    const open = () => visibleOptions(entry).length > 0;
    key(entry.el, "Escape");
    if (document.activeElement && document.activeElement !== document.body) key(document.activeElement, "Escape");
    if (open()) {
      const list = visibleOptions(entry)[0]?.closest('[role="listbox"], [role="menu"], ul');
      if (list) key(list, "Escape");
    }
    if (open()) await waitFor(() => !open() || null, 600);
    if (open()) {
      const backdrop = [...document.querySelectorAll('[class*="backdrop" i]')].find(shown);
      if (backdrop) press(backdrop);
    }
    leave(entry.el);
  }

  async function readOptions(entry) {
    if (entry.kind === "select" || entry.widget === "select2") return selectOptions(entry.el);
    if (entry.choices) return entry.choices.map((c) => c.label);
    const options = await openDropdown(entry);
    const texts = options.map((o) => textOf(o)).filter(Boolean);
    await closeDropdown(entry);
    await settle();
    return [...new Set(texts)];
  }

  async function setDropdown(entry, value) {
    if (entry.widget === "select2") return setSelect(entry, value);
    const el = entry.el;
    const want = String(value);
    const match = () => visibleOptions(entry).find((o) => same(textOf(o), want)) || null;
    let option = null;
    if (el.tagName === "INPUT") {
      typeValue(el, want);
      option = await waitFor(match, 2500);
      if (!option) {
        typeValue(el, "");
        await openDropdown(entry);
        option = await waitFor(match, 1500);
      }
    } else {
      await openDropdown(entry);
      option = await waitFor(match, 2500);
    }
    if (!option) {
      await closeDropdown(entry);
      return result(entry, false, { error: `no option "${want}"` });
    }
    press(option);
    await settle(120);
    if (el.tagName === "INPUT") leave(el);
    await settle();
    const now = dropdownShown(entry);
    return result(entry, same(now, want) || fold(now).split(", ").includes(fold(want)));
  }

  // Typed, then the first suggestion naming both the city and the country,
  // else the first naming the city.
  async function setLocation(entry, value) {
    const el = entry.el;
    const city = squash(value?.city ?? value);
    const country = squash(value?.country ?? "");
    const has = (o, s) => !s || fold(textOf(o)).includes(fold(s));
    typeValue(el, city);
    // A place lookup can be slow: the suggestions are waited for.
    const option =
      (await waitFor(() => visibleOptions(entry).find((o) => has(o, city) && has(o, country)) || null, 8000)) ||
      visibleOptions(entry).find((o) => has(o, city)) ||
      null;
    if (option) {
      press(option);
      await settle(120);
    }
    leave(el);
    await settle();
    // Kept only when a suggestion was picked: the words typed into the box
    // are not a chosen place.
    const now = dropdownShown(entry) || (entry.widget ? "" : el.value);
    return result(entry, !!option && fold(now).includes(fold(city)), option ? {} : { error: `no suggestion for "${city}"` });
  }

  const digits = (s) => String(s || "").replace(/\D+/g, "");

  // A country-code picker is set by dial code, then the national number is
  // typed; a single phone field takes the whole international number.
  async function setPhone(entry, value) {
    const el = entry.el;
    const code = digits(value?.code);
    const number = squash(value?.number ?? value);
    const full = squash(value?.full ?? number);
    const combo = code ? comboDialPickerOf(el) : null;
    if (combo) {
      const pick = { el: combo, kind: "dropdown", widget: widgetOf(combo) };
      const options = await openDropdown(pick);
      const country = fold(value?.country || "");
      const withCode = options.filter((o) => digits(textOf(o).match(DIAL)?.[0]) === code);
      const option = withCode.find((o) => country && fold(textOf(o)).startsWith(country)) || withCode[0] || null;
      if (option) {
        press(option);
        await settle(120);
      } else {
        await closeDropdown(pick);
      }
      // A box that keeps the calling code in its own text ("+39 …", as
      // react-phone-number-input does on Recruitee) takes the whole number:
      // the bare number would be read as a calling code.
      const inText = /^\s*\+/.test(el.value || "");
      typeValue(el, inText ? `+${code} ${number}` : number);
      leave(el);
      await settle();
      const chosen = dropdownShown(pick);
      const codeKept = inText ? digits(el.value).startsWith(code) : !!option && digits(chosen.match(DIAL)?.[0] || chosen) === code;
      return result(entry, codeKept && digits(el.value).endsWith(digits(number)), { code: chosen || null });
    }
    const iti = el.closest(".iti, .intl-tel-input");
    if (iti && code) {
      const flag = iti.querySelector(".iti__selected-country, .iti__selected-flag, .selected-flag, button[aria-haspopup]");
      if (flag) {
        press(flag);
        const item = await waitFor(
          () => [...document.querySelectorAll(`[data-dial-code="${code}"]`)].find((li) => shown(li) && !li.closest(".iti__preferred")) || null,
          2000
        );
        if (item) press(item);
        await settle();
      }
      typeValue(el, number);
      leave(el);
      await settle();
      const dial = squash(
        iti.querySelector(".iti__selected-dial-code")?.textContent ||
          iti.querySelector("[aria-label*='+'], [title*='+']")?.getAttribute("title") ||
          ""
      );
      const codeKept = digits(dial).endsWith(code) || digits(el.value).startsWith(code);
      return result(entry, codeKept && digits(el.value).endsWith(digits(number)), { code: dial });
    }
    const picker = code ? dialPickerOf(el) : null;
    if (picker) {
      const option = [...picker.options].find((o) => digits(o.textContent.match(DIAL)?.[0]) === code);
      if (option) {
        picker.value = option.value;
        picker.dispatchEvent(new Event("input", { bubbles: true }));
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }
      typeValue(el, number);
      leave(el);
      await settle();
      const codeKept = !!option && picker.value === option.value;
      return result(entry, codeKept && digits(el.value) === digits(number), { code: option ? squash(option.textContent) : null });
    }
    typeValue(el, full);
    leave(el);
    await settle();
    return result(entry, digits(el.value) === digits(full));
  }

  async function setRichText(entry, value) {
    const el = entry.el;
    const text = String(value ?? "");
    focusOn(el);
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, text);
    leave(el);
    await settle();
    const now = fold(textOf(el));
    return result(entry, now.includes(fold(text).slice(0, 60)));
  }

  function fileFrom({ name, type, base64 }) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type });
  }

  // The element a page takes dropped files on, around its file input.
  const DROP = '[data-dropzone], [class*="dropzone" i], [class*="drop-zone" i], [class*="drop_zone" i]';

  async function setFile(entry, value) {
    const el = entry.el;
    const files = (Array.isArray(value) ? value : [value]).filter(Boolean).map(fileFrom);
    if (!files.length) return result(entry, false, { error: "no file to upload" });
    const list = new DataTransfer();
    for (const f of files) list.items.add(f);
    const names = files.map((f) => f.name);
    const zone = el.closest(DROP) || adapter?.dropZone?.(el) || null;
    const area = zone || el.closest("fieldset, [class*='field' i], [class*='upload' i]") || el.parentElement;

    // The page may replace the box around the input once a file is in
    // (Greenhouse shows the file in its place): the name is looked for in the
    // field's group too, which stays.
    const group = el.closest('[role="group"], fieldset');
    const nameShows = () => names.every((n) => [area, group].some((a) => a?.isConnected && (a.textContent || "").includes(n)));
    const inInput = () => names.every((n) => [...(el.files || [])].some((f) => f.name === n));

    el.files = list.files;
    fire(el, "input");
    fire(el, "change");
    let ok = await waitFor(() => nameShows() || null, 2500);
    if (!ok && zone) {
      for (const type of ["dragenter", "dragover", "drop"]) {
        zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: list }));
      }
      ok = await waitFor(() => nameShows() || null, 4000);
    }
    // Uploaded once the name shows, or the input holds the file and nothing
    // is still in progress.
    const busy = () =>
      [area, group].some((a) => a?.isConnected && !!a.querySelector('[role="progressbar"]:not([aria-valuenow="100"]), progress:not([value="100"])'));
    if (!ok && inInput()) ok = (await waitFor(() => !busy() || null, 8000)) && inInput();
    // The input replaced by an upload in progress: done when the progress
    // ends and the file's name shows.
    if (!ok && busy()) ok = (await waitFor(() => !busy() || null, 30000)) && nameShows();
    return { ...result(entry, !!ok), files: names };
  }

  const SETTERS = {
    text: setText,
    email: setText,
    number: setText,
    textarea: setText,
    date: setDate,
    select: setSelect,
    radio: setRadio,
    checkbox: setCheckbox,
    checkboxes: setCheckboxes,
    dropdown: setDropdown,
    location: setLocation,
    phone: setPhone,
    richtext: setRichText,
    file: setFile
  };

  function entryFor(id) {
    let entry = registry.get(id);
    if (entry && entry.el.isConnected) return entry;
    discover();
    entry = registry.get(id);
    return entry && entry.el.isConnected ? entry : null;
  }

  async function fill(fills) {
    const results = [];
    for (const f of fills || []) {
      const entry = entryFor(f.id);
      if (!entry) {
        results.push({ id: f.id, kept: false, error: "the field is no longer on the page" });
        continue;
      }
      const own = adapter?.setters?.[entry.widget] || adapter?.setters?.[entry.kind];
      const setter = own || SETTERS[entry.kind] || setText;
      try {
        results.push(await setter(entry, f.value, { press, typeValue, waitFor, settle, visibleOptions, result }));
      } catch (err) {
        results.push({ id: f.id, kept: false, error: String(err?.message || err) });
      }
    }
    return results;
  }

  // -------------------------------------------------------------------------
  // Steps, validation, the confirmation
  // -------------------------------------------------------------------------

  const STEP_TEXT = {
    submit:
      /^(submit|submit (my |your )?application|send( my)? application|send|apply|apply now|finish|complete( application)?|trimite|trimite (aplica[tț]ia|candidatura|cv-ul)|aplic[aă]( acum)?|finalizeaz[aă]|bewerbung (absenden|senden)|absenden|envoyer( ma candidature)?|postuler)$/i,
    review: /^(review|review (application|and submit|& submit)|verific[aă]|revizuie[sș]te)$/i,
    next: /^(next|next step|continue|save (and|&) continue|continue to next step|proceed|urm[aă]torul( pas)?|continu[aă]|mai departe|pasul urm[aă]tor|weiter|suivant)\b/i
  };

  const buttonText = (b) => squash(b.value && b.tagName === "INPUT" ? b.value : textOf(b) || b.getAttribute("aria-label"));

  function stepButtons(root = formRoot()) {
    const own = adapter?.steps?.(document);
    const doc = root.ownerDocument;
    const pool = [
      ...root.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'),
      ...doc.querySelectorAll('footer button, [class*="footer" i] button, [class*="actions" i] button')
    ].filter((b, i, all) => all.indexOf(b) === i && shown(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
    const out = { next: null, review: null, submit: null };
    for (const which of ["submit", "review", "next"]) {
      const b = own?.[which] || pool.find((x) => STEP_TEXT[which].test(buttonText(x)));
      if (b) out[which] = { id: b.dataset.bidbotButton || (b.dataset.bidbotButton = `b${++counter}`), text: buttonText(b) };
    }
    if (!out.submit && !out.next) {
      // A form with one plain submit button: that is its submit.
      const plain = pool.find((b) => b.matches('button[type="submit"], input[type="submit"]') && root.contains(b));
      if (plain) out.submit = { id: plain.dataset.bidbotButton || (plain.dataset.bidbotButton = `b${++counter}`), text: buttonText(plain) };
    }
    return out;
  }

  // A Submit, Review or Next button the page shows but holds disabled.
  function heldBack(root = formRoot()) {
    return [...root.querySelectorAll('button, input[type="submit"], [role="button"]')].some(
      (b) => shown(b) && (b.disabled || b.getAttribute("aria-disabled") === "true") && Object.values(STEP_TEXT).some((re) => re.test(buttonText(b)))
    );
  }

  // A page can hold its button back for a moment (Workable shows submit
  // disabled until its own checks have run): waited for, briefly.
  async function pressStep(which, root = formRoot()) {
    const step = stepButtons(root)[which] || (await waitFor(() => stepButtons(root)[which] || null, 5000));
    if (!step) return { pressed: false, error: `no ${which} control on the page` };
    const b = document.querySelector(`[data-bidbot-button="${step.id}"]`);
    press(b);
    await settle(200);
    return { pressed: true, text: step.text };
  }

  const ERROR_CLASS = /(^|[\s_-])(error|errors|invalid|field-error|error-message|form-error|is-invalid|has-error)([\s_-]|$)/i;

  // What the page says is wrong: each invalid field with its message, and
  // any alert shown.
  function validation(root = formRoot()) {
    const doc = root.ownerDocument;
    const out = [];
    const seen = new Set();
    const add = (fieldId, text) => {
      text = squash(text).slice(0, 200);
      if (!text || seen.has(text)) return;
      seen.add(text);
      out.push({ field: fieldId, text });
    };
    for (const el of root.querySelectorAll('[aria-invalid="true"]')) {
      const id = el.dataset.bidbotField || null;
      const msg =
        idsText(doc, el.getAttribute("aria-errormessage")) ||
        idsText(doc, el.getAttribute("aria-describedby")) ||
        [...(el.closest("div, fieldset, li")?.querySelectorAll("*") || [])].filter((n) => ERROR_CLASS.test(n.className?.baseVal ?? n.className) && shown(n)).map(textOf)[0] ||
        "this field is not accepted";
      add(id, msg);
    }
    for (const n of root.querySelectorAll('[role="alert"], [aria-live="assertive"]')) {
      if (shown(n) && textOf(n)) add(null, textOf(n));
    }
    for (const n of root.querySelectorAll("[class]")) {
      const cls = n.className?.baseVal ?? n.className;
      if (typeof cls !== "string" || !ERROR_CLASS.test(cls) || !shown(n)) continue;
      if (n.matches(CANDIDATES) || n.querySelector(CANDIDATES)) continue;
      const t = textOf(n);
      if (t && t.length < 200) add(n.closest("[data-bidbot-field]")?.dataset.bidbotField || null, t);
    }
    return out;
  }

  const CONFIRM_TEXT =
    /thank(s| you) for (applying|your (application|interest|submission))|application (has been |was )?(successfully )?(submitted|received|sent|complete)|we('ve| have) received your application|your application (is|has been) (on its way|in|submitted)|aplica[tț]ia (ta |dvs\.? )?a fost (trimis[aă]|[iî]nregistrat[aă]|primit[aă])|mul[tț]umim pentru (aplicare|aplica[tț]ie|candidatur[aă])|candidatura (ta |dvs\.? )?a fost (trimis[aă]|[iî]nregistrat[aă])|vielen dank f[uü]r ihre bewerbung/i;

  // A page that says the person had already applied is no confirmation, even
  // where it thanks them for their interest (Recruitee's answer to a second
  // application).
  function confirmation(doc = document) {
    const own = adapter?.confirmation?.(doc);
    if (own) return typeof own === "string" ? own : textOf(doc.body).slice(0, 200);
    const body = wordsOf(doc.body);
    if (adapter?.alreadyApplied?.(doc) || ALREADY.test(body)) return null;
    const m = body.match(CONFIRM_TEXT);
    return m ? m[0] : null;
  }

  // -------------------------------------------------------------------------
  // What kind of page this is (design decision 14). Read-only: nothing here
  // is clicked, typed into or waited out.
  // -------------------------------------------------------------------------

  const ALREADY =
    /you('ve| have) already applied|already (submitted|sent) (an |your )?application|already applied (for|to) this|ai aplicat deja|a[tț]i aplicat deja|aplicat deja la acest|sie haben sich bereits beworben/i;
  const CLOSED =
    /no longer accepting applications|(we )?could(n['’]?t| not) find (this|the) (job|position|posting|vacancy)|(this|the) (job|position|posting|role|vacancy)( you('re| are) looking for)? (is no longer (available|open|active)|has (been )?(closed|expired|filled|removed))|job (posting )?(not found|no longer exists|has expired)|position (has been )?filled|(applications|posting) (are |is )?(now )?closed|anun[tț]ul (a expirat|nu mai este (activ|disponibil))|postul nu mai este disponibil|nu mai (accept[aă]|prime[sș]te) (aplic[aă]ri|candidaturi)|stelle ist (nicht mehr|bereits) (verf[uü]gbar|besetzt)/i;
  const CODE_FIELD = /one[- ]?time|\botp\b|verification code|security code|confirmation code|6[- ]digit|cod(ul)? de (verificare|confirmare|securitate)/i;
  const CODE_TEXT =
    /we('ve| have)? (sent|emailed|texted) (you )?(a |an )?(\d[- ]digit |verification |one[- ]time |security )?code|enter the (\d[- ]digit |verification )?code|check your (email|phone) for a code|am trimis un cod|introdu(ce[tț]i)? codul/i;
  const ACCOUNT_TEXT = /\b(create (an |your )?account|register|sign up|creeaz[aă] (un )?cont|[iî]nregistr(are|eaz[aă]-te)|cont nou)\b/i;
  const GUEST_TEXT = /apply (as (a )?guest|without (an )?account)|continue as (a )?guest|guest (apply|application)|f[aă]r[aă] cont|ca invitat/i;
  const SIGNIN_TEXT = /\b(sign in|log in|login|autentific[aă]-te|conecteaz[aă]-te|intr[aă] [iî]n cont)\b/i;
  const ASSESSMENT_HOSTS =
    /(^|\.)(hackerrank\.com|codility\.com|testgorilla\.com|hirevue\.com|codesignal\.com|coderbyte\.com|devskiller\.com|testdome\.com|mettl\.com|pymetrics\.(com|ai)|harver\.com|criteriacorp\.com|shl\.com|vidcruiter\.com|willo\.video|sparkhire\.com|myinterview\.com|hireflix\.com|canditech\.io|toggl\.com)$/i;
  const EXCLUDED_HOSTS = /(^|\.)(linkedin\.com|indeed\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2}))$/i;

  const hostOf = (url) => {
    try {
      return new URL(url, location.href).hostname.toLowerCase();
    } catch {
      return "";
    }
  };

  // On screen, at a size a person could interact with: a challenge frame
  // parked off-screen for an invisible check is not a stop.
  function onScreen(el) {
    if (!shown(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 30 && r.height >= 30 && r.bottom > 0 && r.right > 0 && r.top < innerHeight * 3 && r.left < innerWidth;
  }

  function challenge(doc) {
    const solved = (name) => [...doc.querySelectorAll(`[name="${name}"]`)].some((n) => squash(n.value));
    for (const f of doc.querySelectorAll("iframe[src]")) {
      const src = f.getAttribute("src") || "";
      if (!onScreen(f) || /size=invisible/.test(src)) continue;
      if (/recaptcha\/(api2|enterprise)\/bframe/.test(src)) return "a reCAPTCHA challenge";
      if (/recaptcha\/(api2|enterprise)\/anchor/.test(src) && !solved("g-recaptcha-response")) return "a reCAPTCHA checkbox";
      if (/hcaptcha\.com/.test(src) && !solved("h-captcha-response")) return "an hCaptcha check";
      if (/challenges\.cloudflare\.com/.test(src) && !solved("cf-turnstile-response")) return "a Cloudflare Turnstile check";
      if (/captcha-delivery\.com/.test(src)) return "a DataDome check";
    }
    const page = Check?.challenge?.(doc);
    if (page && !/reCAPTCHA|hCaptcha|Turnstile/i.test(page)) return page;
    return null;
  }

  // { kind, reason } — the first that applies — or null for an ordinary page.
  function situation(doc = document) {
    const host = location.hostname.toLowerCase();
    if (EXCLUDED_HOSTS.test(host)) return { kind: "excluded", reason: `${host} is never applied through` };

    const body = wordsOf(doc.body);
    const closed = adapter?.closed?.(doc) || (CLOSED.test(body) && body.match(CLOSED)[0]) || (/^(404|page not found|not found)\b/i.test(doc.title || "") && doc.title);
    if (closed) return { kind: "closed", reason: typeof closed === "string" ? squash(closed) : "the posting is closed" };

    const already = adapter?.alreadyApplied?.(doc) || (ALREADY.test(body) && body.match(ALREADY)[0]);
    if (already) return { kind: "already-applied", reason: typeof already === "string" ? squash(already) : "already applied" };

    const ch = challenge(doc);
    if (ch) return { kind: "challenge", reason: ch };

    const codeField = [...doc.querySelectorAll('input:not([type="hidden"])')].find(
      (el) => shown(el) && (el.getAttribute("autocomplete") === "one-time-code" || CODE_FIELD.test(`${el.name} ${el.id} ${el.getAttribute("placeholder") || ""} ${cleanQuestion(rawQuestion(el, doc.body))}`))
    );
    if (codeField || CODE_TEXT.test(body.slice(0, 4000))) return { kind: "code", reason: "a verification code was asked for" };

    const passwords = [...doc.querySelectorAll('input[type="password"]')].filter(shown);
    const ownSignIn = adapter?.signIn?.(doc);
    if (passwords.length >= 2 || (passwords.length && ACCOUNT_TEXT.test(body.slice(0, 6000)) && !SIGNIN_TEXT.test(wordsOf(passwords[0].form || doc.body, 600)))) {
      if (!GUEST_TEXT.test(body)) return { kind: "account", reason: "the site wants an account created first" };
    }
    if (ownSignIn || passwords.length) {
      if (!GUEST_TEXT.test(body)) return { kind: "signin", reason: ownSignIn ? squash(ownSignIn) : "a sign-in form where the application should be" };
    }

    const assessment =
      adapter?.assessment?.(doc) ||
      [...doc.querySelectorAll("a[href], iframe[src]")].map((n) => hostOf(n.getAttribute("href") || n.getAttribute("src"))).find((h) => ASSESSMENT_HOSTS.test(h));
    if (assessment) return { kind: "assessment", reason: typeof assessment === "string" ? `an assessment on ${assessment}` : "an assessment" };

    return null;
  }

  // -------------------------------------------------------------------------
  // The whole reading, and the messages the worker sends
  // -------------------------------------------------------------------------

  function scan() {
    const root = formRoot();
    const fields = root === document.body && !countFields(document.body) ? [] : discover(root);
    return {
      url: location.href,
      host: location.hostname,
      frame: window.top === window ? "top" : "child",
      title: document.title,
      lang: (document.documentElement.getAttribute("lang") || "").toLowerCase(),
      adapter: adapter?.name || null,
      situation: situation(document),
      confirmation: confirmation(document),
      hasForm: fields.length > 0,
      hasFile: fields.some((f) => f.kind === "file"),
      fields,
      steps: stepButtons(root),
      validation: validation(root)
    };
  }

  const HANDLERS = {
    APPLY_PING: () => ({ kit: true, url: location.href, adapter: adapter?.name || null }),
    APPLY_SCAN: async () => {
      const first = scan();
      const { submit, next, review } = first.steps;
      if (!first.hasForm || submit || next || review || !heldBack()) return first;
      await waitFor(() => {
        const steps = stepButtons();
        return steps.submit || steps.next || steps.review ? steps : null;
      }, 5000);
      return scan();
    },
    APPLY_OPTIONS: async (msg) => {
      const entry = entryFor(msg.id);
      if (!entry) throw new Error("the field is no longer on the page");
      return { options: await readOptions(entry) };
    },
    APPLY_FILL: async (msg) => {
      const results = await fill(msg.fills);
      return { results, validation: validation(formRoot()) };
    },
    APPLY_STEP: (msg) => pressStep(msg.which),
    APPLY_CHECK: () => ({ situation: situation(document), confirmation: confirmation(document), validation: validation(formRoot()) })
  };

  // An adapter takes the page when the page is on one of its hosts. A saved
  // page names the site it came from in its <base>, so the tests' copies are
  // matched as the site's own pages are.
  function use(own) {
    const hosts = own?.hosts || [];
    const on = (host) => hosts.some((h) => host === h || host.endsWith(`.${h}`));
    let based = "";
    try {
      based = new URL(document.baseURI).hostname.toLowerCase();
    } catch {}
    if (!hosts.length || on(location.hostname.toLowerCase()) || on(based)) adapter = own;
    return adapter === own;
  }

  globalThis.BidbotApplyKit = {
    use,
    scan,
    discover,
    fill,
    readOptions: async (id) => readOptions(entryFor(id)),
    stepButtons,
    pressStep,
    validation,
    confirmation,
    situation,
    formatDate,
    waitFor,
    press,
    typeValue,
    focusOn,
    leave,
    settle: (ms) => settle(ms),
    shown,
    switchedOff,
    textOf,
    fold,
    squash
  };

  chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    const handler = HANDLERS[message?.type];
    if (!handler) return undefined;
    Promise.resolve()
      .then(() => handler(message))
      .then(
        (reply) => sendResponse({ ok: true, ...reply }),
        (err) => sendResponse({ ok: false, error: String(err?.message || err) })
      );
    return true;
  });
})();
