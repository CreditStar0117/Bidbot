// Where does this posting apply? On the board, through a link out to the
// employer's or an ATS's site, or by email.
//
// Loaded into every board's tab beside pagecheck.js. The worker asks it once
// the description is read (FIND_APPLY); the answer goes into the run history,
// where saved jobs are grouped by the host they apply on, and later tells the
// locator where to start. A board script that knows its own Apply control
// better sets BidbotApplyLink.board = (doc) => ({ kind, url, email }).
//
// FIND_APPLY is read-only. PRESS_APPLY, sent only by the application queue
// when a job is being applied to, presses the board's own Apply control: the
// one way into a form that opens on the board, in a modal or in a new tab.

(() => {
  if (globalThis.BidbotApplyLink) return;

  // What an Apply control says, in English, Romanian and the EU boards'
  // other languages. Matched against the whole of a short control's text.
  const APPLY_TEXT =
    /^\s*(easy |quick )?(apply|applied)( now| here| online| today)?( for (this|the) (job|position|role))?( on (the )?(company|employer)('s)? (site|website|page))?( externally)?\s*[›»→↗]?\s*$|^\s*(aplic[aă]|aplica)( acum| rapid| la job| pe site(ul)? (companiei|angajatorului))?\s*$|^\s*(trimite|trimiteți|trimiteti) (cv|cv-ul)( tau| dvs)?\s*$|^\s*candideaz[aă]( acum)?\s*$|^\s*(jetzt )?bewerben\s*$|^\s*postuler\s*$/i;

  // Words beside an address that make it the way to apply.
  const EMAIL_CONTEXT =
    /\b(send|email|e-mail|mail|forward)\b[^.]{0,40}\b(cv|resume|résumé|application)\b|\b(trimite|trimiteți|trimiteti|transmite|transmiteți)\b[^.]{0,40}\bcv\b|\bcv[- ]?(ul|urile)?\b[^.]{0,40}\b(la|pe) adresa\b|\bapply by e-?mail\b/i;

  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

  const textOf = (el) =>
    String(el?.innerText ?? el?.textContent ?? el?.value ?? "")
      .replace(/\s+/g, " ")
      .trim();

  function shown(el) {
    if (!el?.isConnected) return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle?.(el);
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    return typeof el.getClientRects === "function" ? el.getClientRects().length > 0 : true;
  }

  function labelOf(el) {
    return (textOf(el) || el.getAttribute("aria-label") || el.getAttribute("title") || "").slice(0, 80);
  }

  function absolute(href, doc) {
    try {
      return new URL(href, doc.baseURI).href;
    } catch {
      return null;
    }
  }

  function emailOf(href) {
    const m = String(href || "").match(/^mailto:([^?]+)/i);
    return m ? decodeURIComponent(m[1]).trim() : null;
  }

  // The Apply controls on the page, shown ones first.
  function controls(doc) {
    const all = [
      ...doc.querySelectorAll('a[href], button, [role="button"], input[type="submit"], input[type="button"]')
    ].filter((el) => {
      const label = labelOf(el);
      return label.length <= 60 && APPLY_TEXT.test(label);
    });
    return all.filter(shown).concat(all.filter((el) => !shown(el)));
  }

  // An address offered as the way to apply: a mailto link or a written
  // address, with words about sending a CV near it.
  function applyEmail(doc) {
    for (const a of doc.querySelectorAll('a[href^="mailto:" i]')) {
      const near = textOf(a.closest("p, li, div, section") || a.parentElement).slice(0, 400);
      if (EMAIL_CONTEXT.test(near)) return emailOf(a.getAttribute("href"));
    }
    for (const block of doc.querySelectorAll("p, li")) {
      const text = textOf(block);
      if (text.length > 400 || !EMAIL_CONTEXT.test(text)) continue;
      const m = text.match(EMAIL_RE);
      if (m) return m[0];
    }
    return null;
  }

  function find(doc = document) {
    const own = globalThis.BidbotApplyLink.board?.(doc);
    if (own?.kind) return { ...own, from: "board" };

    for (const el of controls(doc)) {
      const href = el.getAttribute?.("href");
      const email = emailOf(href);
      if (email) return { kind: "email", email, label: labelOf(el) };
      if (href && !/^(#|javascript:)/i.test(href)) {
        const url = absolute(href, doc);
        if (url) return { kind: "link", url, label: labelOf(el) };
      }
      // A button with nowhere to go opens the board's own form or modal.
      return { kind: "board", url: doc.location?.href || null, label: labelOf(el) };
    }

    const email = applyEmail(doc);
    if (email) return { kind: "email", email };
    return { kind: "none", url: doc.location?.href || null };
  }

  // Presses the Apply control: mailto links and LinkedIn or Indeed links are
  // never pressed.
  function press(doc = document) {
    const found = find(doc);
    if (found.kind === "email" || found.kind === "none") return { pressed: false, ...found };
    const el = controls(doc).find((c) => {
      const href = c.getAttribute?.("href") || "";
      return !/^mailto:/i.test(href) && !/(^|\.)(linkedin\.com|indeed\.[a-z.]+)(\/|$)/i.test(absolute(href, doc)?.replace(/^https?:\/\//, "") || "");
    });
    if (!el) return { pressed: false, ...found };
    el.scrollIntoView?.({ block: "center" });
    el.click();
    return { pressed: true, ...found };
  }

  globalThis.BidbotApplyLink = { find, press, board: null };

  chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "FIND_APPLY" && message?.type !== "PRESS_APPLY") return undefined;
    try {
      sendResponse({ ok: true, ...(message.type === "FIND_APPLY" ? find(document) : press(document)) });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
    return undefined;
  });
})();
