import { useEffect, useId, useRef, useState } from "react";
import { Link, useRouter } from "../lib/router";
import { useSEO } from "../lib/useSEO";
import { useAuth } from "../lib/AuthContext";
import { authLinkWithReturn } from "../lib/authRedirect";
import {
  ACKNOWLEDGMENTS,
  CHANNEL_DISCLOSURES,
  DECLINE_INSURANCE_ACK,
  describeChannelFees,
  emptyAnswers,
  signingProblems,
  type ChannelAnswers,
  type SigningAckKey,
} from "../lib/consignmentAgreement";
import { CHANNEL_LABELS, CONSIGNMENT_CHANNELS } from "../lib/consignmentMath";
import {
  CONSIGN_SIGN_PATH,
  loadInvite,
  signAgreement,
  signedAgreementUrl,
  useEstimatorConfig,
  type AgreementSource,
  type InviteView,
} from "../lib/consignmentApi";
import { AgreementText } from "../components/consignment/AgreementText";
import { PayoutEstimator } from "../components/consignment/PayoutEstimator";
import { InsuranceOptions, ShippingRiskNotice } from "../components/consignment/ShippingInsuranceChoice";
import { insuranceCostExample } from "../lib/consignmentInsurance";

// /consign/sign?t=<secret> (the emailed link) or ?a=<agreement id> (opened
// from their account): a consignor reviews and signs their consignment
// agreement. They must be signed in with the email it was sent to. An
// updated agreement (they signed an earlier one) says what changed, that
// their current agreement stays in force until they sign, and shows their
// current choices next to each question. They read
// the whole agreement, answer Yes or No for each sales channel, choose on
// additional insurance (nothing is pre-selected, but Option A is marked
// Recommended and declining needs its own risk confirmation), tick each
// acknowledgment, and type their legal name twice. The server checks all of
// it again and records the signature against the exact text shown (its
// SHA-256). Every shipment is at the consignor's risk (Section 5.1), and the
// page says so before they choose.

type State =
  | { status: "loading" }
  | { status: "error"; message: string; code: number }
  | { status: "ready"; invite: InviteView }
  | { status: "done"; label: string; agreementId: string; pdfReady: boolean; revision: boolean };

function YesNo({
  name,
  value,
  onChange,
  yes,
  no,
}: {
  name: string;
  value: boolean | null;
  onChange: (v: boolean) => void;
  yes: string;
  no: string;
}) {
  return (
    <div className="gg-consign__choices">
      <label className={`gg-consign__choice${value === true ? " is-on" : ""}`}>
        <input type="radio" name={name} checked={value === true} onChange={() => onChange(true)} />
        <span>{yes}</span>
      </label>
      <label className={`gg-consign__choice${value === false ? " is-on" : ""}`}>
        <input type="radio" name={name} checked={value === false} onChange={() => onChange(false)} />
        <span>{no}</span>
      </label>
    </div>
  );
}

function PdfButton({ agreementId }: { agreementId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="gg-btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          // Open the tab first (inside the click) so phones don't block it.
          const tab = window.open("", "_blank");
          try {
            const url = await signedAgreementUrl(agreementId);
            if (tab) tab.location.href = url;
            else window.location.href = url;
          } catch (e) {
            tab?.close();
            setError(e instanceof Error ? e.message : "Could not open the PDF.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Opening…" : "Download signed PDF"}
      </button>
      {error && (
        <p className="gg-alert gg-alert-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

function SignForm({ source, invite, onDone }: { source: AgreementSource; invite: Extract<InviteView, { status: "pending" }>; onDone: (s: State) => void }) {
  const ids = useId();
  const config = useEstimatorConfig();
  const [reachedEnd, setReachedEnd] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  // A channel the agreement has no fees for isn't offered: it's a No, not a question.
  const [channels, setChannels] = useState<ChannelAnswers>(() => {
    const answers = emptyAnswers();
    for (const c of CONSIGNMENT_CHANNELS) if (!invite.terms.channels[c]) answers[c] = false;
    return answers;
  });
  const [insurance, setInsurance] = useState<boolean | null>(null);
  const [acks, setAcks] = useState<Partial<Record<SigningAckKey, boolean>>>({});
  const [legalName, setLegalName] = useState("");
  const [typedSignature, setTypedSignature] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const terms = invite.terms;

  // "I've reviewed the whole agreement" unlocks once the end of it has been on screen.
  useEffect(() => {
    const el = endRef.current;
    if (!el || reachedEnd) return;
    if (typeof IntersectionObserver === "undefined") {
      setReachedEnd(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setReachedEnd(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [reachedEnd]);

  const problems = signingProblems({ acknowledgments: acks, channels, additionalInsurance: insurance, legalName, typedSignature });
  const example = insuranceCostExample(config.status === "ready" ? config.config : null);
  const declineAccepted = acks[DECLINE_INSURANCE_ACK.key] === true;

  function chooseInsurance(v: boolean) {
    setInsurance(v);
    // The risk confirmation is only ever sent with Option B, and is asked again each time it's chosen.
    if (v) setAcks((prev) => ({ ...prev, [DECLINE_INSURANCE_ACK.key]: false }));
  }

  async function submit() {
    setShowProblems(true);
    if (problems.length) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await signAgreement({
        ...source,
        agreementSha256: invite.agreementSha256,
        acknowledgments: insurance === false ? acks : { ...acks, [DECLINE_INSURANCE_ACK.key]: undefined },
        channels,
        additionalInsurance: insurance,
        legalName,
        typedSignature,
      });
      onDone({ status: "done", label: invite.consignmentLabel, agreementId: res.agreementId, pdfReady: res.pdfReady, revision: res.revision ?? Boolean(invite.revision) });
      window.scrollTo({ top: 0 });
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : "Could not record your signature. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const approved = CONSIGNMENT_CHANNELS.filter((c) => channels[c] === true);
  const revision = invite.revision;
  const current = revision?.current ?? null;

  return (
    <div className="gg-consign">
      <header className="gg-consign__head">
        <p className="gg-consign__eyebrow">
          {invite.consignmentLabel} · Version {invite.versionNumber}
        </p>
        <h1>{revision ? "Your updated consignment agreement" : invite.title}</h1>
        <p>
          Hi {invite.consignorName.split(" ")[0]}. Please read the whole agreement, make your choices below, and sign. Take your time: this
          link works until {longDate(invite.expiresAt)}.
        </p>
      </header>

      {revision && (
        <section className="gg-consign__revision" aria-label="What's changed">
          <h2>We've updated the agreement</h2>
          {revision.changeSummary && (
            <p>
              <strong>What changed:</strong> {revision.changeSummary}
            </p>
          )}
          <p>
            Your current agreement{revision.signedVersionNumber ? ` (version ${revision.signedVersionNumber}, signed ${longDate(revision.signedAt)})` : ""}{" "}
            stays in effect until you sign this one. If you don't sign it, your current agreement continues. Once you sign, this version applies to
            sales made from then on; sales already made keep their terms (Section 8.5).
          </p>
          <p>You'll answer each sales channel and choose on insurance again. Your current choices are shown next to each question.</p>
        </section>
      )}

      <section className="gg-consign__card" aria-labelledby={`${ids}-agr`}>
        <h2 id={`${ids}-agr`} className="gg-consign__step">
          1. Read the agreement
        </h2>
        <div className="gg-consign__doc" tabIndex={0} aria-label="Consignment agreement text">
          <AgreementText markdown={invite.renderedMd} />
          <div ref={endRef} className="gg-consign__end">
            End of agreement
          </div>
        </div>
      </section>

      <section className="gg-consign__card" aria-labelledby={`${ids}-ch`}>
        <h2 id={`${ids}-ch`} className="gg-consign__step">
          2. Where may we sell your cards?
        </h2>
        <p className="gg-consign__hint">Answer each one. We'll never list your cards on a channel you decline.</p>
        {CONSIGNMENT_CHANNELS.filter((c) => terms.channels[c]).map((c) => (
          <fieldset key={c} className="gg-consign__channel">
            <legend>{CHANNEL_LABELS[c]}</legend>
            <p>{CHANNEL_DISCLOSURES[c]}</p>
            <p className="gg-consign__fees">Fees as of signing: {describeChannelFees(terms.channels[c]!)} Account-specific fees may differ.</p>
            {current && <p className="gg-consign__current">Right now: {current.channels[c] ? "Yes, approved" : "No, declined"}</p>}
            <YesNo
              name={`${ids}-${c}`}
              value={channels[c]}
              onChange={(v) => setChannels((prev) => ({ ...prev, [c]: v }))}
              yes={`Yes, approve ${CHANNEL_LABELS[c]} sales`}
              no={`No, decline ${CHANNEL_LABELS[c]} sales`}
            />
          </fieldset>
        ))}
      </section>

      <section className="gg-consign__card" aria-labelledby={`${ids}-ins`}>
        <h2 id={`${ids}-ins`} className="gg-consign__step">
          3. Shipping insurance
        </h2>
        <ShippingRiskNotice />
        <h3 className="gg-consign__sub">When we ship your sold cards</h3>
        <p className="gg-consign__text">Choose whether we buy insurance for packages with your cards. You can switch any time in your account.</p>
        {current && current.additionalInsurance !== null && (
          <p className="gg-consign__current">
            Right now: {current.additionalInsurance ? "Option A, additional insurance approved" : "Option B, additional insurance declined"}
          </p>
        )}
        <InsuranceOptions
          name={`${ids}-insurance`}
          value={insurance}
          onChange={chooseInsurance}
          declineAccepted={declineAccepted}
          onDeclineAccepted={(v) => setAcks((prev) => ({ ...prev, [DECLINE_INSURANCE_ACK.key]: v }))}
          service={terms.insurance.service}
          includedCoverageCents={terms.insurance.includedCoverageCents}
          example={example}
        />
        <h3 className="gg-consign__sub">When you send your cards to us</h3>
        <p className="gg-consign__text">
          You choose how to ship them and whether to insure that package, and you pay for it. Until we receive it, the cards are at your risk:
          if the package is lost or damaged on the way, we owe you nothing for it. We strongly recommend a tracked service insured for the
          cards' full value (Section 2.4).
        </p>
      </section>

      <section className="gg-consign__card" aria-labelledby={`${ids}-est`}>
        <h2 id={`${ids}-est`} className="gg-consign__step">
          See what you could receive
        </h2>
        {config.status === "ready" ? (
          <PayoutEstimator config={config.config} insuranceElection={null} />
        ) : config.status === "loading" ? (
          <p className="gg-consign__hint" role="status">
            Loading the estimator…
          </p>
        ) : (
          <p className="gg-consign__hint">The estimator isn't available right now. The agreement above has every rate.</p>
        )}
      </section>

      <section className="gg-consign__card" aria-labelledby={`${ids}-ack`}>
        <h2 id={`${ids}-ack`} className="gg-consign__step">
          4. Acknowledge and sign
        </h2>
        {!reachedEnd && <p className="gg-consign__hint">Scroll through to the end of the agreement to confirm you've reviewed it.</p>}
        <div className="gg-consign__acks">
          {ACKNOWLEDGMENTS.map((a) => {
            const locked = a.key === "reviewed" && !reachedEnd;
            return (
              <label key={a.key} className={`gg-tc-ack${locked ? " is-locked" : ""}`}>
                <input
                  type="checkbox"
                  checked={acks[a.key] === true}
                  disabled={locked}
                  onChange={(e) => setAcks((prev) => ({ ...prev, [a.key]: e.target.checked }))}
                />
                <span>{a.label}</span>
              </label>
            );
          })}
        </div>
        <div className="gg-form gg-consign__sign">
          <label className="gg-field" htmlFor={`${ids}-name`}>
            <span>Full legal name</span>
            <input
              id={`${ids}-name`}
              autoComplete="name"
              value={legalName}
              maxLength={200}
              onChange={(e) => setLegalName(e.target.value)}
            />
          </label>
          <label className="gg-field" htmlFor={`${ids}-sig`}>
            <span>Electronic signature: type your full legal name again</span>
            <input
              id={`${ids}-sig`}
              className="gg-consign__signature"
              autoComplete="off"
              value={typedSignature}
              maxLength={200}
              onChange={(e) => setTypedSignature(e.target.value)}
            />
          </label>
        </div>
        {approved.length > 0 && insurance !== null && (
          <p className="gg-consign__summary">
            You're approving sales on {approved.map((c) => CHANNEL_LABELS[c]).join(", ")}, and you{" "}
            {insurance ? "approve additional insurance" : "decline additional insurance and accept the risk of any loss above the included coverage"}.
          </p>
        )}
        {showProblems && problems.length > 0 && (
          <ul className="gg-alert gg-alert-warn gg-consign__problems" role="alert">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {submitError && (
          <p className="gg-alert gg-alert-error" role="alert">
            {submitError}
          </p>
        )}
        <button type="button" className="gg-btn gg-consign__submit" disabled={submitting} onClick={() => void submit()}>
          {submitting ? "Signing…" : revision ? "Sign the updated agreement" : "Sign the agreement"}
        </button>
        <p className="gg-consign__fine">
          Signing records your typed name, choices, the time, your account, IP address and browser with the exact text above. You'll get a
          PDF copy by email and in your account.
        </p>
      </section>
    </div>
  );
}

export default function ConsignSignPage() {
  useSEO({
    title: "Sign your consignment agreement | Geega Games",
    description: "Review and sign your Geega Games consignment agreement.",
    path: CONSIGN_SIGN_PATH,
    noIndex: true,
  });
  const { query } = useRouter();
  const token = query.get("t") ?? "";
  const agreementId = query.get("a") ?? "";
  const source: AgreementSource | null = token ? { t: token } : agreementId ? { agreementId } : null;
  const sourceKey = token || agreementId;
  const { user, loading: authLoading } = useAuth();
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    if (authLoading || !user || !sourceKey) return;
    let cancelled = false;
    setState({ status: "loading" });
    loadInvite(token ? { t: token } : { agreementId }).then(
      (invite) => !cancelled && setState({ status: "ready", invite }),
      (e: unknown) =>
        !cancelled &&
        setState({
          status: "error",
          message: e instanceof Error ? e.message : "Something went wrong. Please try again.",
          code: (e as { status?: number }).status ?? 0,
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [token, agreementId, sourceKey, user, authLoading]);

  const here = token ? `${CONSIGN_SIGN_PATH}?t=${encodeURIComponent(token)}` : `${CONSIGN_SIGN_PATH}?a=${encodeURIComponent(agreementId)}`;

  if (!source) {
    return (
      <div className="gg-page gg-consign-page">
        <h1>Consignment agreement</h1>
        <p className="gg-alert gg-alert-error" role="alert">
          This link is missing its code. Open the newest email from Geega Games and use the button in it.
        </p>
      </div>
    );
  }

  if (authLoading) {
    return (
      <div className="gg-page gg-consign-page" aria-busy="true">
        <h1>Consignment agreement</h1>
        <p role="status">Loading…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="gg-page gg-consign-page">
        <h1>Sign in to open your agreement</h1>
        <p>
          Your consignment agreement is tied to your email address. Sign in, or create a free account, using the same email the invitation was
          sent to. You'll come right back here.
        </p>
        <div className="gg-consign__auth">
          <Link to={authLinkWithReturn("/login", here)} className="gg-btn">
            Sign in
          </Link>
          <Link to={authLinkWithReturn("/signup", here)} className="gg-btn gg-btn-ghost">
            Create an account
          </Link>
        </div>
      </div>
    );
  }

  if (state.status === "loading") {
    return (
      <div className="gg-page gg-consign-page" aria-busy="true">
        <h1>Consignment agreement</h1>
        <p role="status">Opening your agreement…</p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="gg-page gg-consign-page">
        <h1>Consignment agreement</h1>
        <p className="gg-alert gg-alert-error" role="alert">
          {state.message}
        </p>
        {state.code === 403 && <p>You're signed in as {user.email}.</p>}
      </div>
    );
  }

  if (state.status === "done" && state.revision) {
    return (
      <div className="gg-page gg-consign-page">
        <h1>Thanks, your updated agreement is signed</h1>
        <p className="gg-alert gg-alert-ok" role="status">
          {state.label}: the updated agreement is now in effect.{" "}
          {state.pdfReady ? "We've emailed you a PDF copy." : "Your PDF copy is being prepared; it'll be in your account shortly."}
        </p>
        <p>
          It applies to sales made from now on. Sales made before you signed keep the terms they were made under. Your channel answers and insurance
          choice are the ones you just made, and you can change them any time in your account.
        </p>
        <div className="gg-consign__auth">
          <PdfButton agreementId={state.agreementId} />
          <Link to="/account/consignments" className="gg-btn gg-btn-ghost">
            View my consignment
          </Link>
        </div>
      </div>
    );
  }

  if (state.status === "done") {
    return (
      <div className="gg-page gg-consign-page">
        <h1>Thanks, your agreement is signed</h1>
        <p className="gg-alert gg-alert-ok" role="status">
          {state.label} is signed. {state.pdfReady ? "We've emailed you a PDF copy." : "Your PDF copy is being prepared; it'll be in your account shortly."}
        </p>
        <p>
          Next, send us your cards. <strong>Insure the package for the full value of the cards:</strong> until we receive it, they're at your
          risk. We'll confirm when they arrive, inspect them, and post the cards we accept to your account before anything is listed.
        </p>
        <div className="gg-consign__auth">
          <PdfButton agreementId={state.agreementId} />
          <Link to="/account/consignments" className="gg-btn gg-btn-ghost">
            View my consignment
          </Link>
        </div>
      </div>
    );
  }

  const invite = state.invite;
  if (invite.status === "signed") {
    return (
      <div className="gg-page gg-consign-page">
        <h1>This agreement is already signed</h1>
        <p>
          {invite.consignmentLabel} was signed on {new Date(invite.signedAt).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" })}.
        </p>
        <div className="gg-consign__auth">
          <PdfButton agreementId={invite.agreementId} />
          <Link to="/account/consignments" className="gg-btn gg-btn-ghost">
            View my consignment
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="gg-page gg-consign-page">
      <SignForm source={source} invite={invite} onDone={setState} />
    </div>
  );
}
