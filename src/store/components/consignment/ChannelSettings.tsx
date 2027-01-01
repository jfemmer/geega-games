import { useId, useState } from "react";
import { CHANNEL_DISCLOSURES, channelApprovalText, describeChannelFees, type AgreementTerms } from "../../lib/consignmentAgreement";
import { CHANNEL_LABELS, CONSIGNMENT_CHANNELS, type ConsignmentChannel } from "../../lib/consignmentMath";
import { addBusinessDays, formatBusinessDate } from "../../lib/businessDays";
import { setChannel } from "../../lib/consignmentApi";

// Account > Consignments: the consignor's sales channels, each with a switch
// (agreement Section 3.3). Turning one off asks once more and says when the
// listings come down (the website at once, TCGplayer and eBay within 2
// Business Days); the last channel on can't be turned off. Turning one on
// shows its fees from the agreement they signed and needs their approval,
// which the server records in our own wording.

type Channels = Partial<Record<ConsignmentChannel, boolean>>;

export function ChannelSettings({
  consignmentId,
  channels,
  terms,
  onChanged,
}: {
  consignmentId: string;
  channels: Channels;
  terms: AgreementTerms;
  onChanged: (channels: Channels) => void;
}) {
  const ids = useId();
  const [open, setOpen] = useState<ConsignmentChannel | null>(null);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // When TCGplayer or eBay listings come down if turned off now (2 Business Days).
  const [removeBy] = useState(() => formatBusinessDate(addBusinessDays(Date.now(), 2)));

  // Channels in the agreement they signed, plus any on now.
  const shown = CONSIGNMENT_CHANNELS.filter((c) => terms.channels[c] || channels[c] === true);
  const onCount = CONSIGNMENT_CHANNELS.filter((c) => channels[c] === true).length;

  function toggle(c: ConsignmentChannel) {
    setOpen((prev) => (prev === c ? null : c));
    setApproved(false);
    setMessage(null);
  }

  async function change(c: ConsignmentChannel, on: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await setChannel({ consignmentId, channel: c, on, approve: on && approved });
      const next = res.channels ?? { ...channels, [c]: on };
      onChanged(next);
      setOpen(null);
      setApproved(false);
      const name = CHANNEL_LABELS[c];
      let text: string;
      if (!res.changed) text = `${name} was already ${on ? "on" : "off"}.`;
      else if (on) text = `${name} is on. We may now list your accepted cards there.`;
      else if (c === "website")
        text =
          res.websiteCopiesRemoved > 0
            ? `Website sales are off. We've taken ${res.websiteCopiesRemoved === 1 ? "1 copy" : `${res.websiteCopiesRemoved} copies`} of your cards off the site.`
            : "Website sales are off.";
      else text = `${name} is off. We'll take your cards off ${name} by ${removeBy}.`;
      setMessage({ ok: true, text: res.changed && res.emailed ? `${text} We've emailed you a record.` : text });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not change that channel. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gg-myconsign__ch" aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`}>Sales channels</h3>
      <p className="gg-consign__hint">Choose where we may sell your cards. A sale made before you turn a channel off still goes through.</p>
      {message && (
        <p className={`gg-alert ${message.ok ? "gg-alert-ok" : "gg-alert-error"}`} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}
      <ul className="gg-myconsign__chlist">
        {shown.map((c) => {
          const on = channels[c] === true;
          const name = CHANNEL_LABELS[c];
          const last = on && onCount <= 1;
          const fees = terms.channels[c];
          const isOpen = open === c;
          return (
            <li key={c} className="gg-myconsign__chrow">
              <div className="gg-myconsign__chhead">
                <span className="gg-myconsign__chname">{name}</span>
                <span className={`gg-myconsign__chstate gg-myconsign__chstate--${on ? "on" : "off"}`}>{on ? "On" : "Off"}</span>
                {(on || fees) && (
                  <button
                    type="button"
                    className="gg-btn gg-btn-ghost gg-btn-sm"
                    aria-expanded={isOpen}
                    aria-controls={`${ids}-${c}`}
                    disabled={busy || last}
                    onClick={() => toggle(c)}
                  >
                    {on ? "Turn off" : "Turn on"}
                  </button>
                )}
              </div>
              {last && <p className="gg-consign__hint">This is your only channel, so it stays on. To stop selling, contact us to get your cards back.</p>}
              {isOpen && (
                <div id={`${ids}-${c}`} className="gg-myconsign__chconfirm">
                  {on ? (
                    <>
                      <p>
                        {c === "website"
                          ? "Turn off website sales? We'll take your cards off our website right away."
                          : `Turn off ${name}? We'll take your cards off ${name} by ${removeBy} (within 2 business days).`}{" "}
                        You can turn it back on later.
                      </p>
                      <div className="gg-btn-row">
                        <button type="button" className="gg-btn gg-btn-sm" disabled={busy} onClick={() => void change(c, false)}>
                          {busy ? "Saving…" : `Turn off ${name}`}
                        </button>
                        <button type="button" className="gg-btn gg-btn-ghost gg-btn-sm" disabled={busy} onClick={() => toggle(c)}>
                          Keep it on
                        </button>
                      </div>
                    </>
                  ) : fees ? (
                    <>
                      <p>{CHANNEL_DISCLOSURES[c]}</p>
                      <p className="gg-consign__fees">Fees from your agreement: {describeChannelFees(fees)} Account-specific fees may differ.</p>
                      <label className="gg-tc-ack">
                        <input type="checkbox" checked={approved} disabled={busy} onChange={(e) => setApproved(e.target.checked)} />
                        <span>{channelApprovalText(c)}</span>
                      </label>
                      <div className="gg-btn-row">
                        <button type="button" className="gg-btn gg-btn-sm" disabled={busy || !approved} onClick={() => void change(c, true)}>
                          {busy ? "Saving…" : `Turn on ${name}`}
                        </button>
                        <button type="button" className="gg-btn gg-btn-ghost gg-btn-sm" disabled={busy} onClick={() => toggle(c)}>
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
