// A fixture application form built with the widget libraries ATS forms use,
// for the form engine's setters (tasks 8.2 and 8.3). Every widget keeps its
// value in its own state — React's, MUI's, React-Select's, Select2's,
// intl-tel-input's — and copies it to window.__state, which the tests read:
// a value counts only if the page's own state holds it, not just the DOM.
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Select from "react-select";
import Autocomplete from "@mui/material/Autocomplete";
import TextField from "@mui/material/TextField";
import MuiSelect from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import $ from "jquery";
import select2 from "select2";
import intlTelInput from "intl-tel-input";

window.__state = {};

function useExposed(key, initial) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    window.__state[key] = value;
  }, [key, value]);
  return [value, setValue];
}

const Field = ({ id, label, required, children }) => (
  <div className="field">
    <label htmlFor={id} id={`${id}-label`}>
      {label}
      {required ? <span className="asterisk"> *</span> : null}
    </label>
    {children}
  </div>
);

const YEARS = ["0-2", "3-5", "6-10", "10+"].map((v) => ({ value: v, label: v }));
const LANGUAGES = ["English", "Romanian", "German"];
const CITIES = [
  "Paris, Texas, United States",
  "Paris, Île-de-France, France",
  "Bucharest, Romania",
  "Cluj-Napoca, Cluj, Romania",
  "Berlin, Germany"
];

// Suggestions after a pause, as a geocoder's arrive; nothing is kept until
// one is picked, and leaving the box without picking clears it.
function LocationBox() {
  const [location, setLocation] = useExposed("location", "");
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState([]);
  useEffect(() => {
    if (!text || text === location) {
      setFound([]);
      return undefined;
    }
    const t = setTimeout(() => {
      setFound(CITIES.filter((c) => c.toLowerCase().includes(text.toLowerCase())));
      setOpen(true);
    }, 200);
    return () => clearTimeout(t);
  }, [text, location]);
  return (
    <Field id="location" label="Location (city)" required>
      <input
        id="location"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls="location-list"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setLocation("");
        }}
        onBlur={() => setTimeout(() => {
          setOpen(false);
          setText((t) => (t === window.__state.location ? t : ""));
        }, 150)}
      />
      {open && found.length ? (
        <ul id="location-list" role="listbox" className="suggestions">
          {found.map((c) => (
            <li
              key={c}
              role="option"
              aria-selected={c === location}
              onClick={() => {
                setLocation(c);
                setText(c);
                setOpen(false);
              }}
            >
              {c}
            </li>
          ))}
        </ul>
      ) : null}
    </Field>
  );
}

// A widget that only answers a person's own typing: synthetic events change
// nothing, so a value set by script reads back as unfilled.
function Stubborn() {
  const [code, setCode] = useExposed("referral", "");
  return (
    <Field id="referral" label="Referral code">
      <input id="referral" value={code} onChange={(e) => e.nativeEvent.isTrusted && setCode(e.target.value)} />
    </Field>
  );
}

function fileInfo(file) {
  return file.arrayBuffer().then((buf) => ({
    name: file.name,
    type: file.type,
    size: file.size,
    head: String.fromCharCode(...new Uint8Array(buf.slice(0, 5)))
  }));
}

function Files() {
  const [resume, setResume] = useExposed("resume", null);
  const [word, setWord] = useExposed("wordcv", null);
  const [portfolio, setPortfolio] = useExposed("portfolio", null);
  const [over, setOver] = useState(false);
  return (
    <>
      <Field id="resume" label="Resume/CV" required>
        <input id="resume" type="file" accept=".pdf,.doc,.docx" required onChange={async (e) => setResume(e.target.files[0] ? await fileInfo(e.target.files[0]) : null)} />
        {resume ? <span className="file-name">{resume.name}</span> : null}
      </Field>
      <Field id="wordcv" label="CV for the agency (Word only)">
        <input id="wordcv" type="file" accept=".doc,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={async (e) => setWord(e.target.files[0] ? await fileInfo(e.target.files[0]) : null)} />
        {word ? <span className="file-name">{word.name}</span> : null}
      </Field>
      <div className="field">
        <p id="portfolio-q">Portfolio (drop a file)</p>
        <div
          className={`dropzone${over ? " over" : ""}`}
          onDragEnter={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={async (e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) setPortfolio(await fileInfo(f));
          }}
        >
          {/* As some drop zones do, the input itself is not listened to. */}
          <input id="portfolio" type="file" aria-labelledby="portfolio-q" style={{ display: "none" }} />
          {portfolio ? <span className="file-name">{portfolio.name}</span> : <span>Drag a file here</span>}
        </div>
      </div>
    </>
  );
}

function App() {
  const [name, setName] = useExposed("name", "");
  const [why, setWhy] = useExposed("why", "");
  const [country, setCountry] = useExposed("country", "");
  const [years, setYears] = useExposed("years", null);
  const [language, setLanguage] = useExposed("language", null);
  const [level, setLevel] = useExposed("level", "");
  const [auth, setAuth] = useExposed("auth", "");
  const [consent, setConsent] = useExposed("consent", false);
  const [start, setStart] = useExposed("start", "");
  const [notes, setNotes] = useExposed("notes", "");
  const notesRef = useRef(null);

  return (
    <form id="application" onSubmit={(e) => e.preventDefault()}>
      <Field id="name" label="Full name" required>
        <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field id="why" label="Why do you want to join us?">
        <textarea id="why" maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} />
      </Field>
      <Field id="country" label="Country of residence" required>
        <select id="country" value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">Select…</option>
          <option value="RO">Romania</option>
          <option value="DE">Germany</option>
          <option value="US">United States</option>
        </select>
      </Field>
      <Field id="years" label="Years of experience" required>
        <Select inputId="years" aria-labelledby="years-label" classNamePrefix="select" options={YEARS} value={YEARS.find((o) => o.value === years) || null} onChange={(v) => setYears(v?.value ?? null)} isSearchable />
      </Field>
      <div className="field">
        <Autocomplete
          id="language"
          options={LANGUAGES}
          value={language}
          onChange={(_e, v) => setLanguage(v)}
          renderInput={(params) => <TextField {...params} label="Preferred language" />}
        />
      </div>
      <div className="field">
        <FormControl fullWidth>
          <InputLabel id="level-label">English level</InputLabel>
          <MuiSelect labelId="level-label" id="level" label="English level" value={level} onChange={(e) => setLevel(e.target.value)}>
            <MenuItem value="B2">B2 — Upper intermediate</MenuItem>
            <MenuItem value="C1">C1 — Advanced</MenuItem>
            <MenuItem value="C2">C2 — Proficient</MenuItem>
          </MuiSelect>
        </FormControl>
      </div>
      <fieldset className="field">
        <legend>Are you authorised to work in the EU? *</legend>
        {["Yes", "No"].map((v) => (
          <label key={v} className="choice">
            <input type="radio" name="auth" value={v} checked={auth === v} onChange={() => setAuth(v)} required />
            {v}
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label className="choice">
          <input type="checkbox" id="consent" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
          I agree to the processing of my personal data for this application
        </label>
      </div>
      <Field id="start" label="Earliest start date">
        <input id="start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      </Field>
      <LocationBox />
      <Stubborn />
      <div className="field">
        <p id="notes-label">Additional information</p>
        <div
          id="notes"
          ref={notesRef}
          className="editor"
          contentEditable
          suppressContentEditableWarning
          aria-labelledby="notes-label"
          onInput={(e) => setNotes(e.currentTarget.textContent)}
        />
      </div>
      <Files />
      <div className="field" id="vanilla" />
      <button type="submit">Submit application</button>
    </form>
  );
}

// Widgets outside React, as many ATS pages still carry: Select2 on a plain
// select, intl-tel-input on a plain input.
function vanilla() {
  const host = document.getElementById("vanilla");
  host.innerHTML = `
    <div class="field">
      <label for="notice">Notice period</label>
      <select id="notice" style="width: 100%">
        <option value=""></option>
        <option value="0">Immediately</option>
        <option value="2w">2 weeks</option>
        <option value="1m">1 month</option>
        <option value="3m">3 months</option>
      </select>
    </div>
    <div class="field">
      <label for="phone">Phone</label>
      <input id="phone" type="tel">
    </div>`;
  select2(window, $);
  $("#notice").select2({ placeholder: "Choose…" }).on("change", (e) => {
    window.__state.notice = $(e.target).val();
  });
  const phone = document.getElementById("phone");
  const iti = intlTelInput(phone, { initialCountry: "us", separateDialCode: true });
  const keep = () => {
    window.__state.phone = { dial: iti.getSelectedCountryData().dialCode, number: phone.value };
  };
  phone.addEventListener("countrychange", keep);
  phone.addEventListener("input", keep);
  keep();
}

createRoot(document.getElementById("root")).render(<App />);
// After React's first commit, so the vanilla widgets' host exists.
const wait = setInterval(() => {
  if (document.getElementById("vanilla")) {
    clearInterval(wait);
    vanilla();
    window.__ready = true;
  }
}, 20);
