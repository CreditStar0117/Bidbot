// DevJob.ro. Loaded after content-eu-kit.js, which does the streaming,
// limits, title match and description reading.
//
// DevJob publishes every live job in one public feed, so there is nothing to
// search or page through: the feed is read once, newest first, and the kit
// keeps the jobs whose title matches.
//
//   GET /api/jobsLight -> [{ name, company, jobUrl, isPaused, activeFrom,
//                             actualCity, language,
//                             workplace: "remote" | "hybrid" | "office" }]
//
// The feed cannot be asked for remote jobs only; workplace goes along with
// each card and the worker drops the hybrid and office ones.
//
// A posting is /jobs/<jobUrl>, rendered in the browser; the kit waits for its
// description and reads it with the generic fallbacks.
//
// Wrapped in a function so injecting it again cannot redeclare anything.

(() => {
  // The language a posting is written for. Postings asking for German or
  // French are left out: the resume is in English, and such a job is screened
  // out by the prompt anyway, after a visit and a generation it did not need.
  const DEVJOB_LANGUAGES = /^(?:english|romanian|)$/i;

  BidbotEuKit.run({
    key: "devjob",
    name: "DevJob.ro",

    isListPage: () => !/^\/(?:[a-z]{2}\/)?jobs\/[^/]+/.test(location.pathname),

    async *pages() {
      const jobs = await BidbotEuKit.getJson(`${location.origin}/api/jobsLight`);
      if (!Array.isArray(jobs)) return;

      const live = jobs
        .filter((j) => j?.name && j.jobUrl && !j.isPaused && DEVJOB_LANGUAGES.test(String(j.language || "").trim()))
        .sort((a, b) => (Date.parse(b.activeFrom) || 0) - (Date.parse(a.activeFrom) || 0));

      // One "page": the whole feed. The kit stops at its limits.
      yield live.map((j) => ({
        title: j.name,
        company: j.company,
        href: `${location.origin}/jobs/${encodeURIComponent(j.jobUrl)}`,
        location: j.actualCity || j.cityCategory || "",
        workplace: j.workplace || null
      }));
    },

    detail: {
      selectors: [".job-description", "[class*='job-description']", "[class*='jobDescription']", "[class*='description']"]
    }
  });
})();
