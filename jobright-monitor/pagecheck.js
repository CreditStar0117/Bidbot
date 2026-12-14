// Is this page a bot check or a sign-in wall, instead of what was asked for?
//
// Loaded first into every board's tab (beside workplace.js), so each board's
// script can say so in its FEED_STATUS and PING: a scheduled run then ends
// that board's step as "blocked" and goes on with the next, and leaves the tab
// open for the person.
//
// Read-only, and only that. Nothing here clicks, types, waits out or submits
// anything: a check page is for the person to pass, never for BidBot.

(() => {
  if (globalThis.BidbotPageCheck) return;

  // Titles bot-check pages carry while they hold the real page back.
  const CHALLENGE_TITLE =
    /just a moment|attention required|verify(ing)? (that )?you are (a )?human|checking (if the site connection is secure|your browser)|are you a robot|security check|access denied|pardon our interruption|one more step|bot protection|captcha/i;

  // Markup of the common check services: Cloudflare (interstitial and
  // Turnstile), PerimeterX, DataDome, hCaptcha, reCAPTCHA's image challenge
  // (the checkbox on its own is part of many ordinary forms) and Akamai.
  const CHALLENGE_SELECTORS = [
    ["#challenge-form", "Cloudflare check"],
    ["#challenge-running", "Cloudflare check"],
    ["#challenge-stage", "Cloudflare check"],
    ["#cf-challenge-running", "Cloudflare check"],
    [".cf-browser-verification", "Cloudflare check"],
    ['iframe[src*="challenges.cloudflare.com"]', "Cloudflare Turnstile"],
    ["#px-captcha", "PerimeterX check"],
    ['iframe[src*="captcha-delivery.com"]', "DataDome check"],
    ['iframe[src*="hcaptcha.com"]', "hCaptcha"],
    ['iframe[src*="recaptcha/api2/bframe"]', "reCAPTCHA challenge"],
    ["#sec-if-cpt-container", "Akamai check"]
  ];

  const CHALLENGE_TEXT =
    /verify you are human|checking your browser before accessing|needs to review the security of your connection|press (and|&) hold|enable javascript and cookies to continue|unusual traffic from your (computer|network)/i;

  // What a sign-in wall says. Not "sign up" or "join": newsletter and cookie
  // boxes say those too.
  const SIGNIN_TEXT =
    /\b(sign in|log in|login|create (an |your )?account|continue with (google|email|apple|linkedin))\b/i;

  // A box that can be closed is a prompt, not a wall: the boards' own scripts
  // close those (Glassdoor's sign-up prompt after "Show more jobs").
  const CLOSE =
    'button[aria-label*="close" i], button[class*="CloseButton"], button[class*="close" i], [data-test*="close" i], [data-dismiss]';

  const DIALOGS =
    '[role="dialog"], [aria-modal="true"], dialog[open], [data-test*="authModal" i], [class*="authModal" i], [class*="login-modal" i], [id*="loginModal" i]';

  // On the page and drawn: an element display:none, visibility:hidden or with
  // no box is not standing in anyone's way.
  function visible(el) {
    if (!el || !el.isConnected) return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle?.(el);
    if (style && (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0)) return false;
    return typeof el.getClientRects === "function" ? el.getClientRects().length > 0 : true;
  }

  const textOf = (el) => String(el?.innerText ?? el?.textContent ?? "").replace(/\s+/g, " ").trim();

  function challenge(doc = document) {
    for (const [selector, name] of CHALLENGE_SELECTORS) {
      if (doc.querySelector(selector)) return name;
    }
    if (CHALLENGE_TITLE.test(doc.title || "")) return `a check page ("${(doc.title || "").trim().slice(0, 60)}")`;
    // A short page that says nothing but "prove you are human".
    const text = textOf(doc.body);
    if (text.length < 3000 && CHALLENGE_TEXT.test(text)) return "a page asking to prove you are human";
    return null;
  }

  function signin(doc = document) {
    const password = [...doc.querySelectorAll('input[type="password"]')].find(visible);
    if (password) return "a password field where the page should be";
    for (const dialog of doc.querySelectorAll(DIALOGS)) {
      if (!visible(dialog) || !SIGNIN_TEXT.test(textOf(dialog).slice(0, 2000))) continue;
      if ([...dialog.querySelectorAll(CLOSE)].some(visible)) continue;
      return "a sign-in box over the page";
    }
    return null;
  }

  // { kind: "challenge" | "signin", why } or null.
  function blocked(doc = document) {
    const c = challenge(doc);
    if (c) return { kind: "challenge", why: c };
    const s = signin(doc);
    if (s) return { kind: "signin", why: s };
    return null;
  }

  globalThis.BidbotPageCheck = { blocked, challenge, signin, visible };
})();
