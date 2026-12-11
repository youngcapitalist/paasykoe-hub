"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCourse, EXAM_TARGETS } from "../courses";
import {
  WTP_BUDGET_QUESTION,
  WTP_EXTRA_QUESTIONS,
  WTP_QUESTIONS,
  computeWtpScore,
  wtpScoreToPriceEur,
  wtpScoreToVipPriceEur,
  formatPriceEur,
  resolvePrimaryCode,
  recommendationsIncludeWtpOffer,
  qualifiesForWtpOffer,
  wtpAlignedAltPriceEur,
} from "../../lib/wtp";
import { persistHubOffer, clearHubOffer, loadHubOffer } from "../../lib/wtp-persist";
import { buildQuizMeta } from "../../lib/hub-quiz-labels";
import QuizAnalyzing from "./QuizAnalyzing";

const COURSE_CODES = ["A", "B", "C", "E", "F"];
const targetField = (code) =>
  code === "unknown" ? "En tiedä vielä" : EXAM_TARGETS.find((t) => t.code === code)?.field || null;

const TARGET_OPTIONS = [
  ...EXAM_TARGETS.map((t) => ({ label: `Valintakoe ${t.code} — ${t.field}`, code: t.code })),
  { label: "En tiedä vielä", code: "unknown", exclusive: true },
];

function captureTrafficAttribution() {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const utm = {};
  for (const key of ["source", "medium", "campaign", "term", "content"]) {
    const v = params.get(`utm_${key}`);
    if (v) utm[key] = v;
  }
  if (document.referrer) {
    try {
      const host = new URL(document.referrer).hostname;
      if (host && host !== window.location.hostname) utm.referrer = host;
    } catch {
      /* ignore invalid referrer */
    }
  }
  return Object.keys(utm).length ? utm : null;
}

const QUESTIONS = [
  {
    type: "pain",
    q: "Mikä painaa mieltäsi juuri nyt eniten?",
    options: [
      { label: "Pelkään, etten pääse sisään ollenkaan", key: "fear", reassure: "Pelko on aiheellinen — paikoista kilpaillaan kovasti. Hyvä uutinen: sisäänpääsy ei ole sattumaa vaan valmistautumisen tulosta." },
      { label: "En tiedä, mille alalle minun pitäisi hakea", key: "unsure", reassure: "Et ole yksin — moni epäröi. Tämä testi antaa sinulle selkeän suunnan jo tänään." },
      { label: "Aika tuntuu loppuvan kesken ennen koetta", key: "time", reassure: "Aikaa on juuri sen verran kuin sen käyttää oikein. Strukturoitu valmennus säästää kuukausien hapuilun." },
      { label: "Pärjäänkö muita hakijoita paremmin?", key: "compete", reassure: "Erottuminen ratkaisee. Ne, jotka harjoittelevat oikeaa vastaustekniikkaa, ovat etulyöntiasemassa." },
    ],
  },
  {
    type: "targets",
    multi: true,
    q: "Mitkä valintakokeista kuulostaa ennakkoon kiinnostavimmilta?",
    hint: "Valitse yksi tai useampi — suositus perustuu valintoihisi.",
    options: TARGET_OPTIONS,
  },
  {
    type: "interest",
    q: "Mikä kouluaineissa sytytti sinut eniten?",
    options: [
      { label: "Matematiikka, fysiikka ja logiikka", scores: { A: 2 } },
      { label: "Kemia, biologia ja ihmiskeho", scores: { B: 2 } },
      { label: "Luonto, eläimet ja ympäristö", scores: { C: 2 } },
      { label: "Ihmiset, psykologia ja opettaminen", scores: { E: 2 } },
      { label: "Talous, yhteiskunta ja yrittäjyys", scores: { F: 2 } },
    ],
  },
  {
    type: "interest",
    q: "Millaisessa työssä näet itsesi 10 vuoden päästä?",
    options: [
      { label: "Kehittämässä teknologiaa tai ohjelmistoja", scores: { A: 2 } },
      { label: "Hoitamassa potilaita tai tutkimassa lääkkeitä", scores: { B: 2 } },
      { label: "Tutkimassa luontoa ja ratkomassa ympäristöongelmia", scores: { C: 2 } },
      { label: "Opettamassa ja tukemassa ihmisten kasvua", scores: { E: 2 } },
      { label: "Johtamassa yritystä tai tekemässä kauppaa", scores: { F: 2 } },
    ],
  },
  {
    type: "interest",
    q: "Mikä tuntuu sinusta palkitsevimmalta?",
    options: [
      { label: "Vaikean ongelman ratkaiseminen", scores: { A: 2 } },
      { label: "Konkreettinen ihmisten auttaminen", scores: { B: 2, E: 1 } },
      { label: "Oivallus siitä, miten elämä ja luonto toimivat", scores: { C: 2 } },
      { label: "Toisen ihmisen onnistumisen näkeminen", scores: { E: 2 } },
      { label: "Tavoitteen saavuttaminen ja menestyminen", scores: { F: 2 } },
    ],
  },
  {
    type: "interest",
    q: "Mikä kuvaa sinua parhaiten?",
    options: [
      { label: "Analyyttinen ja looginen", scores: { A: 2, F: 1 } },
      { label: "Sinnikäs ja tarkka", scores: { B: 2 } },
      { label: "Utelias ja tutkiva", scores: { C: 2 } },
      { label: "Empaattinen ja kannustava", scores: { E: 2 } },
      { label: "Tavoitteellinen ja ulospäinsuuntautunut", scores: { F: 2 } },
    ],
  },
];

/** Budjettikysymys kyselyn keskellä (pain + kohteet + kiinnostus, sitten budjetti, loput). */
const BUDGET_STEP_INDEX = 3;
const QUIZ_LENGTH = QUESTIONS.length + 1;

function questionForStep(step) {
  if (step === BUDGET_STEP_INDEX) return { type: "budget", ...WTP_BUDGET_QUESTION };
  const qIndex = step > BUDGET_STEP_INDEX ? step - 1 : step;
  return QUESTIONS[qIndex] || QUESTIONS[0];
}

function algorithmCodeFromScores(scores) {
  let bestCode = null;
  let bestScore = 0;
  for (const code of COURSE_CODES) {
    const s = scores[code] || 0;
    if (s > bestScore) {
      bestScore = s;
      bestCode = code;
    }
  }
  return bestCode;
}

const QUIZ_SCROLL_OFFSET = 12;

function scrollQuizIntoView(el) {
  if (!el || typeof window === "undefined") return;
  const top = el.getBoundingClientRect().top + window.scrollY - QUIZ_SCROLL_OFFSET;
  // iOS Safari often skips smooth scrollTo while the layout is still settling.
  const mobile = window.matchMedia("(max-width: 767px)").matches;
  window.scrollTo({ top: Math.max(0, top), behavior: mobile ? "auto" : "smooth" });
}

function courseHrefWithOffer(course, wtpOffer) {
  const base = (course?.href || "").replace(/\/$/, "");
  if (!base) return "#";
  if (wtpOffer?.checkoutUrl) return wtpOffer.checkoutUrl;
  const persisted = loadHubOffer();
  if (persisted?.token && (!persisted.examCode || persisted.examCode === course.code)) {
    return `${base}/?offer=${encodeURIComponent(persisted.token)}#pricing`;
  }
  return `${base}/#pricing`;
}

const OPTION_BTN =
  "group flex min-h-[48px] w-full touch-manipulation items-center justify-between gap-4 rounded-xl border px-4 py-4 text-left transition-colors sm:px-5";

function applyTargetBoosts(scores, selectedTargets) {
  const next = { ...scores };
  for (const code of selectedTargets) {
    if (code !== "unknown" && COURSE_CODES.includes(code)) {
      next[code] = (next[code] || 0) + 3;
    }
  }
  return next;
}

function Stars({ rating }) {
  return (
    <span className="inline-flex items-center gap-0.5 text-gold" aria-label={`Arvosana ${rating} / 5`}>
      {[0, 1, 2, 3, 4].map((i) => (
        <svg key={i} viewBox="0 0 20 20" className={`h-4 w-4 ${i < Math.round(rating) ? "fill-gold" : "fill-line"}`} aria-hidden>
          <path d="M10 1.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 15.9 4.8 17.6l1-5.8L1.5 7.7l5.9-.9z" />
        </svg>
      ))}
    </span>
  );
}

function CoursePricing({ course, wtpOffer, wtpForThisCourse }) {
  if (wtpForThisCourse && wtpOffer?.priceEur && wtpOffer.examCode === course.code) {
    return (
      <div className="mt-5 border-t border-line pt-5 space-y-4">
        <div>
          <span className="inline-flex items-center gap-2 rounded-pill bg-gold/20 px-3 py-1 font-heading text-xs font-bold uppercase tracking-wider text-navy ring-1 ring-gold/50">
            Kurssitarjous
          </span>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-heading text-2xl font-extrabold text-navy">PRO {formatPriceEur(wtpOffer.priceEur)}</span>
            <span className="font-heading text-lg font-bold text-navy/70">VIP {formatPriceEur(wtpOffer.vipPriceEur ?? wtpScoreToVipPriceEur(wtpOffer.priceEur))}</span>
          </div>
          {wtpOffer.liveMasterclasses && (
            <p className="mt-2 text-sm text-navy/70">Sisältää 4× live-masterclassin keväällä</p>
          )}
        </div>
        <a
          href={courseHrefWithOffer(course, wtpOffer)}
          className="flex min-h-[48px] w-full touch-manipulation items-center justify-center gap-2 rounded-pill bg-navy px-5 py-3.5 font-heading text-sm font-bold text-gold transition-colors hover:bg-navy-light"
        >
          Näytä pakettisi
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </a>
      </div>
    );
  }

  return (
    <>
      <div className="mt-5 flex items-baseline gap-2 border-t border-line pt-5">
        <span className="font-heading text-2xl font-extrabold text-navy">{course.price}</span>
        <span className="text-sm font-semibold text-navy/40 line-through">{course.oldPrice}</span>
        <span className="ml-auto text-sm font-semibold text-navy/60">VIP {course.vipPrice}</span>
      </div>
      <a
        href={courseHrefWithOffer(course, wtpOffer)}
        className="mt-4 flex min-h-[48px] w-full touch-manipulation items-center justify-center gap-2 rounded-pill bg-navy px-5 py-3.5 font-heading text-sm font-bold text-gold transition-colors hover:bg-navy-light"
      >
        {loadHubOffer()?.token ? "Avaa henkilökohtainen tarjous" : "Näytä pakettisi"}
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      </a>
    </>
  );
}

export default function Quiz() {
  const [phase, setPhase] = useState("quiz"); // quiz | email | wtp | result
  const [step, setStep] = useState(0);
  const [wtpStep, setWtpStep] = useState(0);
  const [scores, setScores] = useState({});
  const [pain, setPain] = useState(null);
  const [selectedTargets, setSelectedTargets] = useState([]);
  const [wtpAnswers, setWtpAnswers] = useState({});

  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [wtpOffer, setWtpOffer] = useState(null);
  const [altOffer, setAltOffer] = useState(null);
  const [resultRevealed, setResultRevealed] = useState(false);
  const trafficUtm = useMemo(() => captureTrafficAttribution(), []);
  const rootRef = useRef(null);
  const skipInitialScroll = useRef(true);

  useLayoutEffect(() => {
    if (skipInitialScroll.current) {
      skipInitialScroll.current = false;
      return;
    }
    scrollQuizIntoView(rootRef.current);
  }, [phase, step, wtpStep, resultRevealed]);

  const algoCode = useMemo(() => algorithmCodeFromScores(scores), [scores]);
  const algorithmCourse = useMemo(() => (algoCode ? getCourse(algoCode) : null), [algoCode]);
  const chosenExamCode = selectedTargets.find((c) => c !== "unknown") || null;
  const chosenExamField = targetField(chosenExamCode);
  const primaryCode = useMemo(
    () =>
      selectedTargets.length > 0
        ? resolvePrimaryCode(selectedTargets, algoCode, scores)
        : null,
    [selectedTargets, algoCode, scores]
  );
  const primaryCourse = primaryCode ? getCourse(primaryCode) : null;
  const wtpInRecommendations = recommendationsIncludeWtpOffer(primaryCode, algoCode, selectedTargets);
  const offerExamCode = qualifiesForWtpOffer(primaryCode) ? primaryCode : null;
  const showAltSuggestion =
    algorithmCourse && primaryCourse && algorithmCourse.code !== primaryCourse.code;

  const question =
    phase === "wtp"
      ? WTP_EXTRA_QUESTIONS[wtpStep] || WTP_EXTRA_QUESTIONS[0]
      : questionForStep(step);

  function advanceQuiz(nextScores, nextSelectedTargets = selectedTargets) {
    if (step + 1 >= QUIZ_LENGTH) {
      const nextAlgo = algorithmCodeFromScores(nextScores);
      const nextPrimary = resolvePrimaryCode(nextSelectedTargets, nextAlgo, nextScores);
      setPhase(recommendationsIncludeWtpOffer(nextPrimary, nextAlgo, nextSelectedTargets) ? "wtp" : "email");
    } else {
      setStep((s) => s + 1);
    }
  }

  function toggleTarget(opt) {
    if (opt.exclusive) {
      setSelectedTargets(["unknown"]);
      return;
    }
    setSelectedTargets((prev) => {
      const withoutUnknown = prev.filter((c) => c !== "unknown");
      if (withoutUnknown.includes(opt.code)) {
        return withoutUnknown.filter((c) => c !== opt.code);
      }
      return [...withoutUnknown, opt.code];
    });
  }

  function continueFromTargets() {
    if (selectedTargets.length === 0) return;
    const nextScores = applyTargetBoosts(scores, selectedTargets);
    setScores(nextScores);
    advanceQuiz(nextScores, selectedTargets);
  }

  function answerQuiz(opt) {
    const q = questionForStep(step);
    let nextScores = scores;

    if (q.type === "budget") {
      setWtpAnswers((prev) => ({ ...prev, budget: opt.points }));
    } else if (q.type === "pain") {
      setPain(opt);
    } else if (opt.scores) {
      nextScores = { ...scores };
      for (const [code, pts] of Object.entries(opt.scores)) {
        nextScores[code] = (nextScores[code] || 0) + pts;
      }
      setScores(nextScores);
    }

    advanceQuiz(nextScores);
  }

  function answerWtp(opt) {
    setWtpAnswers((prev) => ({ ...prev, [question.id]: opt.points }));
    if (wtpStep + 1 >= WTP_EXTRA_QUESTIONS.length) {
      setPhase("email");
    } else {
      setWtpStep((s) => s + 1);
    }
  }

  function restart() {
    setPhase("quiz");
    setStep(0);
    setWtpStep(0);
    setScores({});
    setPain(null);
    setSelectedTargets([]);
    setWtpAnswers({});
    setEmail("");
    setError(null);
    setWtpOffer(null);
    setAltOffer(null);
    setResultRevealed(false);
    setSubmitting(false);
    clearHubOffer();
  }

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  async function finalizeAndShowResult() {
    if (!emailValid || submitting) return;
    setSubmitting(true);
    setError(null);
    setResultRevealed(false);
    const leadPreferred =
      selectedTargets.includes("unknown")
        ? "unknown"
        : primaryCode || selectedTargets.find((c) => c !== "unknown") || algoCode;
    const wtpScore = computeWtpScore(wtpAnswers);
    const hasOffer = Boolean(offerExamCode);
    const offeredPriceEur = hasOffer ? wtpScoreToPriceEur(wtpScore, offerExamCode) : null;
    const quizMeta = buildQuizMeta({
      painKey: pain?.key || null,
      painLabel: pain?.label || null,
      wtpAnswers,
      wtpQuestions: WTP_QUESTIONS,
      selectedTargets,
      algorithmCode: algoCode,
      scores,
      utm: trafficUtm,
    });
    try {
      const res = await fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          name: null,
          preferredCode: leadPreferred,
          preferredField: targetField(leadPreferred),
          recommendedCode: algoCode || primaryCode,
          recommendedField: algorithmCourse?.field || primaryCourse?.field,
          painKey: pain?.key || null,
          painLabel: pain?.label || null,
          quizMeta,
          scores,
          wtpScore,
          offeredPriceEur: hasOffer ? offeredPriceEur : null,
          offerExam: hasOffer ? offerExamCode : null,
        }),
      });
      if (!res.ok) throw new Error("request_failed");

      if (hasOffer) {
        const offerRes = await fetch("/api/offer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: email.trim(),
            wtpScore,
            examCode: offerExamCode,
            painKey: pain?.key || null,
            painLabel: pain?.label || null,
            quizMeta,
            recommendedField: algorithmCourse?.field || primaryCourse?.field,
            preferredField: targetField(leadPreferred),
          }),
        });
        if (offerRes.ok) {
          const offerData = await offerRes.json();
          const vipPriceEur = offerData.vipPriceEur ?? wtpScoreToVipPriceEur(offerData.priceEur);
          persistHubOffer({
            token: offerData.token,
            priceEur: offerData.priceEur,
            vipPriceEur,
            examCode: offerData.examCode,
            liveMasterclasses: offerData.liveMasterclasses ?? false,
          });
          setWtpOffer({ ...offerData, vipPriceEur });

          const altCode =
            algorithmCourse &&
            qualifiesForWtpOffer(algorithmCourse.code) &&
            algorithmCourse.code !== offerExamCode
              ? algorithmCourse.code
              : null;
          if (altCode) {
            const altPriceEur = wtpAlignedAltPriceEur(offerData.priceEur, wtpScore, altCode);
            const altRes = await fetch("/api/offer", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                email: email.trim(),
                wtpScore,
                examCode: altCode,
                priceEur: altPriceEur,
                silent: true,
                painKey: pain?.key || null,
                painLabel: pain?.label || null,
                quizMeta,
              }),
            });
            if (altRes.ok) {
              const altData = await altRes.json();
              setAltOffer({
                ...altData,
                vipPriceEur: altData.vipPriceEur ?? wtpScoreToVipPriceEur(altData.priceEur),
              });
            }
          }
        }
      }

      setPhase("result");
    } catch {
      setError("Lähetys ei onnistunut. Tarkista yhteys ja yritä uudelleen.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitEmail(e) {
    e.preventDefault();
    await finalizeAndShowResult();
  }

  const shellClass =
    "quiz-root relative z-10 min-h-[min(68dvh,36rem)] scroll-mt-3 rounded-2xl border border-line bg-white p-5 sm:p-6 md:p-10";

  /* ---------------- sähköposti (viimeisenä ennen tulosta) ---------------- */
  if (phase === "email") {
    return (
      <div ref={rootRef} className={shellClass}>
        <span className="inline-flex items-center gap-2 rounded-pill bg-gold/15 px-3.5 py-1.5 font-heading text-xs font-bold uppercase tracking-wider text-navy ring-1 ring-gold/40">
          Tuloksesi on valmis
        </span>
        <h2 className="mt-5 font-heading text-2xl font-extrabold leading-tight text-navy md:text-3xl">
          Löysimme sinulle sopivimman alan 🎯
        </h2>
        <p className="mt-3 text-[15px] leading-relaxed text-navy/80">
          Kirjoita sähköpostisi, niin näet tuloksesi heti
          {wtpInRecommendations ? " — ja saat henkilökohtaisen kurssitarjouksen" : ""}
          {" "}myös sähköpostiisi.
        </p>

        <form onSubmit={submitEmail} className="mt-6 space-y-4">
          <div>
            <label htmlFor="lead-email" className="sr-only">Sähköposti</label>
            <input
              id="lead-email"
              type="email"
              required
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              className="min-h-[48px] w-full rounded-xl border border-line bg-white px-4 py-3.5 text-base text-navy outline-none transition-colors focus:border-navy"
              placeholder="Sähköpostisi"
            />
          </div>

          {error && <p className="text-sm font-semibold text-red-600">{error}</p>}

          <button
            type="submit"
            disabled={!emailValid || submitting}
            className="flex min-h-[48px] w-full touch-manipulation items-center justify-center gap-2 rounded-pill bg-navy px-5 py-3.5 font-heading text-sm font-bold text-gold transition-colors hover:bg-navy-light disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? "Lähetetään…" : wtpInRecommendations ? "Jatka" : "Näytä tulokseni"}
            {!submitting && (
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            )}
          </button>
          <p className="text-center text-xs text-navy/40">
            Lähettämällä saat tuloksesi ja kurssivinkit sähköpostiisi. Emme jaa tietojasi kolmansille — voit perua viestit milloin tahansa.
          </p>
        </form>
      </div>
    );
  }

  /* ---------------- WTP-lisäkysymykset (F-suositus, ennen sähköpostia) ---------------- */
  if (phase === "wtp") {
    const wtpProgress = ((wtpStep + 1) / WTP_EXTRA_QUESTIONS.length) * 100;
    return (
      <div ref={rootRef} className={shellClass}>
        <span className="inline-flex items-center gap-2 rounded-pill bg-gold/15 px-3.5 py-1.5 font-heading text-xs font-bold uppercase tracking-wider text-navy ring-1 ring-gold/40">
          Viimeiset kysymykset
        </span>
        <div className="mt-5 flex items-center justify-between text-xs font-semibold text-navy/50">
          <span>Kysymys {wtpStep + 1} / {WTP_EXTRA_QUESTIONS.length}</span>
          <span>{Math.round(wtpProgress)} %</span>
        </div>
        <div className="mt-2 h-2 w-full overflow-hidden rounded-pill bg-mist">
          <div className="h-full rounded-pill bg-gold transition-all" style={{ width: `${wtpProgress}%` }} />
        </div>

        <h2 className="mt-7 font-heading text-xl font-extrabold leading-snug text-navy md:text-2xl">
          {question.q}
        </h2>

        {error && <p className="mt-4 text-sm font-semibold text-red-600">{error}</p>}

        <div className="mt-6 space-y-3.5">
          {question.options.map((opt) => (
            <button
              key={opt.label}
              type="button"
              onClick={() => answerWtp(opt)}
              disabled={submitting}
              className={`${OPTION_BTN} border-line bg-white hover:border-navy hover:bg-mist disabled:opacity-50`}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-navy">{opt.label}</span>
                {opt.hint && (
                  <span className="mt-1 block text-sm font-normal leading-relaxed text-navy/65">{opt.hint}</span>
                )}
              </span>
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-mist text-navy/40 transition-colors group-hover:bg-navy group-hover:text-gold">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  /* ---------------- tulos ---------------- */
  if (phase === "result") {
    const displayCourse = primaryCourse || algorithmCourse;
    const displayCode = primaryCode || algoCode;
    const headingCode = chosenExamCode || displayCode;
    const headingField = chosenExamField || displayCourse?.field;
    const choseNonCourse = Boolean(chosenExamCode && !COURSE_CODES.includes(chosenExamCode));
    const primaryHasOffer = wtpOffer?.examCode === displayCode;
    const altCourse =
      showAltSuggestion && algorithmCourse && algorithmCourse.code !== displayCode
        ? algorithmCourse
        : null;
    const altHasOffer = Boolean(altOffer?.examCode && altCourse && altOffer.examCode === altCourse.code);

    if (!resultRevealed) {
      // Näytä kohde vain jos käyttäjä valitsi kokeen itse; algoritmin arvaus ei ole hänen tavoitteensa.
      const destination = chosenExamCode && headingField ? `Valintakoe ${headingCode} — ${headingField}` : null;
      return (
        <div ref={rootRef} className="quiz-root relative z-10 scroll-mt-3">
          <QuizAnalyzing destination={destination} onComplete={() => setResultRevealed(true)} />
        </div>
      );
    }

    return (
      <div ref={rootRef} className={shellClass}>
        <span className="inline-flex items-center gap-2 rounded-pill bg-gold/15 px-3.5 py-1.5 font-heading text-xs font-bold uppercase tracking-wider text-navy ring-1 ring-gold/40">
          Henkilökohtainen suosituksesi
        </span>

        {pain?.reassure && (
          <p className="mt-5 rounded-xl bg-mist px-5 py-4 text-[15px] leading-relaxed text-navy/80">
            {pain.reassure}
          </p>
        )}

        <h2 className="mt-6 font-heading text-2xl font-extrabold leading-tight text-navy md:text-3xl">
          {headingCode && headingField ? (
            <>
              {choseNonCourse ? "Valitsit: " : "Sinulle parhaiten sopiva: "}
              <span className="text-navy">Valintakoe {headingCode} — {headingField}</span>
            </>
          ) : (
            "Henkilökohtainen suosituksesi"
          )}
        </h2>
        {choseNonCourse && (
          <p className="mt-3 text-[15px] leading-relaxed text-navy/80">
            Meillä ei ole vielä valmennuskurssia tähän kokeeseen. Alla on lähin kurssi, jota voimme tarjota.
          </p>
        )}
        {displayCourse?.recommend && !choseNonCourse && (
          <p className="mt-3 text-[15px] leading-relaxed text-navy/80">{displayCourse.recommend}</p>
        )}
        {altCourse && !choseNonCourse && (
          <p className="mt-3 text-[15px] leading-relaxed text-navy/80">
            Vastauksiesi perusteella myös Valintakoe {altCourse.code} — {altCourse.field} sopisi sinulle.
          </p>
        )}

        {displayCourse && (
        <div className="mt-6 rounded-xl border border-line bg-mist/60 p-5">
          <h3 className="font-heading text-sm font-bold uppercase tracking-wide text-navy/60">Soveltuvat koulutukset</h3>
          <p className="mt-1.5 text-[15px] text-navy/80">{displayCourse.koulutus}</p>
        </div>
        )}

        {displayCourse && (
        <div className="mt-8 rounded-2xl border-2 border-gold bg-white p-6 ring-2 ring-gold/30">
          <p className="mb-4 font-heading text-xs font-bold uppercase tracking-wide text-navy/50">
            {choseNonCourse ? "Lähin valmennuskurssimme" : "Sinulle parhaiten sopiva"}
          </p>
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-navy font-heading text-lg font-extrabold text-gold">{displayCourse.code}</span>
            <div>
              <h3 className="font-heading text-lg font-bold leading-tight text-navy">{displayCourse.title}</h3>
              <div className="mt-0.5 flex items-center gap-2 text-sm text-navy/70">
                <Stars rating={displayCourse.rating} />
                <span className="font-semibold text-navy">{displayCourse.rating}/5</span>
              </div>
            </div>
          </div>

          <ul className="mt-4 space-y-2 text-[15px] text-navy/80">
            {displayCourse.perks.map((p) => (
              <li key={p} className="flex gap-2.5">
                <svg viewBox="0 0 20 20" className="mt-0.5 h-5 w-5 shrink-0 fill-gold" aria-hidden><path d="M8 13.2l-3.1-3.1-1.4 1.4L8 16 17 7l-1.4-1.4z" /></svg>
                <span>{p}</span>
              </li>
            ))}
          </ul>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-navy/60">{displayCourse.closing}</span>
          </div>

          <CoursePricing
            course={displayCourse}
            wtpOffer={wtpOffer}
            wtpForThisCourse={primaryHasOffer}
          />
        </div>
        )}

        {altCourse && (
          <div className="mt-6 rounded-2xl border border-line bg-white p-6">
            <h3 className="font-heading text-sm font-bold uppercase tracking-wide text-navy/50">Myös sinulle sopiva</h3>
            <div className="mt-4 flex items-center gap-3">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-navy font-heading text-lg font-extrabold text-gold">{altCourse.code}</span>
              <div>
                <h4 className="font-heading text-lg font-bold leading-tight text-navy">{altCourse.title}</h4>
                <p className="mt-0.5 text-sm text-navy/70">{altCourse.field}</p>
              </div>
            </div>
            {altCourse.recommend && (
              <p className="mt-3 text-sm leading-relaxed text-navy/75">{altCourse.recommend}</p>
            )}
            <CoursePricing
              course={altCourse}
              wtpOffer={altHasOffer ? altOffer : null}
              wtpForThisCourse={altHasOffer}
            />
          </div>
        )}

        <button onClick={restart} className="mt-6 text-sm font-semibold text-navy/60 underline underline-offset-4 hover:text-navy">
          Tee testi uudelleen
        </button>
      </div>
    );
  }

  /* ---------------- varsinaiset quiz-kysymykset ---------------- */
  const quizProgress = ((step + 1) / QUIZ_LENGTH) * 100;
  const selectedSummary = selectedTargets.map((code) =>
    code === "unknown" ? "En tiedä vielä" : `Koe ${code}`
  );

  return (
    <div ref={rootRef} className={shellClass}>
      <div className="flex items-center justify-between text-xs font-semibold text-navy/50">
        <span>Kysymys {step + 1} / {QUIZ_LENGTH}</span>
        <span>{Math.round(quizProgress)} %</span>
      </div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-pill bg-mist">
        <div className="h-full rounded-pill bg-gold transition-all" style={{ width: `${quizProgress}%` }} />
      </div>

      <h2 className="mt-7 font-heading text-xl font-extrabold leading-snug text-navy md:text-2xl">
        {question.q}
      </h2>
      {question.hint && (
        <p className="mt-2 text-sm leading-relaxed text-navy/65">{question.hint}</p>
      )}

      {question.multi ? (
        <>
          <div className="mt-6 space-y-3.5">
            {question.options.map((opt) => {
              const selected = selectedTargets.includes(opt.code);
              return (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => toggleTarget(opt)}
                  aria-pressed={selected}
                  className={`${OPTION_BTN} ${
                    selected
                      ? "border-2 border-navy bg-navy text-gold shadow-sm"
                      : "border-line bg-white hover:border-navy hover:bg-mist"
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border-2 ${
                        selected ? "border-gold bg-gold text-navy" : "border-line bg-white text-transparent"
                      }`}
                      aria-hidden
                    >
                      <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="currentColor">
                        <path d="M8 13.2l-3.1-3.1-1.4 1.4L8 16 17 7l-1.4-1.4z" />
                      </svg>
                    </span>
                    <span className={`block text-[15px] font-semibold ${selected ? "text-gold" : "text-navy"}`}>{opt.label}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {selectedSummary.length > 0 && (
            <p className="mt-4 text-sm font-semibold text-navy">
              Valittu: {selectedSummary.join(" · ")}
            </p>
          )}
          <div className="sticky bottom-0 z-20 -mx-5 mt-5 border-t border-line bg-white/95 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0 sm:backdrop-blur-none">
            <button
              type="button"
              onClick={continueFromTargets}
              disabled={selectedTargets.length === 0}
              className="flex min-h-[48px] w-full touch-manipulation items-center justify-center gap-2 rounded-pill bg-navy px-5 py-3.5 font-heading text-sm font-bold text-gold transition-colors hover:bg-navy-light disabled:cursor-not-allowed disabled:opacity-40"
            >
              Jatka
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
          </div>
        </>
      ) : (
      <div className="mt-6 space-y-3.5">
        {question.options.map((opt) => (
            <button
            key={opt.label}
            type="button"
            onClick={() => answerQuiz(opt)}
            className={`${OPTION_BTN} border-line bg-white hover:border-navy hover:bg-mist`}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium text-navy">{opt.label}</span>
              {opt.hint && (
                <span className="mt-1 block text-sm font-normal leading-relaxed text-navy/65">{opt.hint}</span>
              )}
            </span>
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-mist text-navy/40 transition-colors group-hover:bg-navy group-hover:text-gold">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </span>
          </button>
        ))}
      </div>
      )}
    </div>
  );
}
