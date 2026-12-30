-- Consignment shipping risk and insurance (non-destructive).
--
-- Every shipment of a consignor's cards travels at the consignor's risk, and
-- Geega Games strongly recommends insurance. This migration:
--
--   1. records who switched an insurance election and the exact risk wording
--      they confirmed (two new nullable columns on the append-only history);
--   2. makes signing with Option B (decline additional insurance) require a
--      separate "I accept this risk" acknowledgment, kept in the signing
--      record (consignment_sign_agreement, same signature as before);
--   3. lets a signed consignor switch between Option A and Option B from
--      their account (consignment_set_insurance_election). Switching to
--      Option B needs the same risk confirmation. Switching is what Section
--      5.3 of the agreement promises; until now nothing wrote those rows;
--   4. starts the payout estimator with insurance on, unless staff have
--      already saved the estimator settings themselves;
--   5. replaces the text of agreement version 1 with the revised wording
--      (shipping risk, recommended insurance, the 5-day inspection example
--      and the consignor's minimum prices), only while it is still the
--      untouched seeded draft. A draft someone has edited is left alone.
--
-- Nothing is dropped, and no signed agreement or election changes.

-- ============================================================ 1. election history

alter table public.consignment_insurance_elections
  add column if not exists user_id uuid,
  add column if not exists risk_acknowledgment text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'consignment_insurance_elections_risk_ack_len'
      and conrelid = 'public.consignment_insurance_elections'::regclass
  ) then
    alter table public.consignment_insurance_elections
      add constraint consignment_insurance_elections_risk_ack_len
      check (risk_acknowledgment is null or char_length(risk_acknowledgment) between 10 and 1000);
  end if;
end;
$$;

comment on column public.consignment_insurance_elections.user_id is
  'The account that made this election (the signer at signing, the consignor when switching in their account).';
comment on column public.consignment_insurance_elections.risk_acknowledgment is
  'When a consignor switches to Option B from their account: the exact risk wording they confirmed. At signing, the confirmation is in the signature''s acknowledgments (insurance_declined).';

-- ============================================================ 2. signing

create or replace function public.consignment_sign_agreement(
  p_agreement_id uuid,
  p_user_id uuid,
  p_signer_email text,
  p_legal_name text,
  p_typed_signature text,
  p_acknowledgments jsonb,
  p_channels jsonb,
  p_additional_insurance boolean,
  p_agreement_sha256 text,
  p_ip text,
  p_user_agent text
) returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  a public.consignment_agreements%rowtype;
  c public.consignments%rowtype;
  p public.consignors%rowtype;
  v_ack text;
  v_channel text;
  v_sig_id uuid;
  v_now timestamptz := now();
  v_record jsonb;
  v_acks text[] := array['esign', 'reviewed', 'commission', 'deductions', 'shipping_liability', 'inspection', 'term', 'estimates'];
  v_name text := regexp_replace(btrim(coalesce(p_legal_name, '')), '\s+', ' ', 'g');
  v_sig text := regexp_replace(btrim(coalesce(p_typed_signature, '')), '\s+', ' ', 'g');
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  select * into a from public.consignment_agreements where id = p_agreement_id for update;
  if not found then
    raise exception 'That agreement isn''t there.' using errcode = 'GC030';
  end if;
  if a.status = 'signed' then
    raise exception 'This agreement is already signed.' using errcode = 'GC034';
  end if;
  if a.status <> 'pending' then
    raise exception 'This invitation was replaced or cancelled. Use the newest link Geega Games sent you.' using errcode = 'GC035';
  end if;
  if a.invite_expires_at <= v_now then
    raise exception 'This invitation has expired. Ask Geega Games to send a new one.' using errcode = 'GC035';
  end if;

  select * into c from public.consignments where id = a.consignment_id for update;
  select * into p from public.consignors where id = c.consignor_id for update;
  if lower(btrim(coalesce(p_signer_email, ''))) <> a.invited_email then
    raise exception 'Sign in with the email address the invitation was sent to (%).', a.invited_email using errcode = 'GC036';
  end if;
  if p.user_id is not null and p.user_id <> p_user_id then
    raise exception 'This consignment belongs to a different account.' using errcode = 'GC036';
  end if;

  -- They signed exactly the text we froze.
  if p_agreement_sha256 is distinct from a.rendered_sha256 then
    raise exception 'The agreement changed while you were reading it. Reload the page and review it again.' using errcode = 'GC037';
  end if;

  foreach v_ack in array v_acks loop
    if coalesce(p_acknowledgments ->> v_ack, '') <> 'true' then
      raise exception 'Tick every acknowledgment before signing.' using errcode = 'GC038';
    end if;
  end loop;
  foreach v_channel in array array['website', 'tcgplayer', 'ebay'] loop
    if jsonb_typeof(p_channels -> v_channel) is distinct from 'boolean' then
      raise exception 'Answer Yes or No for every sales channel.' using errcode = 'GC038';
    end if;
  end loop;
  if not exists (select 1 from jsonb_each(p_channels) e where e.key in ('website', 'tcgplayer', 'ebay') and e.value = 'true'::jsonb) then
    raise exception 'Approve at least one sales channel, or we can''t sell your cards.' using errcode = 'GC038';
  end if;
  if p_additional_insurance is null then
    raise exception 'Choose whether to approve additional shipping insurance.' using errcode = 'GC038';
  end if;
  -- Declining insurance (Option B) needs its own, separate confirmation.
  if not p_additional_insurance then
    if coalesce(p_acknowledgments ->> 'insurance_declined', '') <> 'true' then
      raise exception 'Confirm that you accept the risk of declining additional insurance, or approve insurance instead.' using errcode = 'GC038';
    end if;
    v_acks := array_append(v_acks, 'insurance_declined'::text);
  end if;
  if char_length(v_name) < 2 or char_length(v_sig) < 2 then
    raise exception 'Enter your full legal name and type it again as your signature.' using errcode = 'GC039';
  end if;
  if lower(v_name) <> lower(v_sig) then
    raise exception 'Your typed signature must match your full legal name exactly.' using errcode = 'GC039';
  end if;

  v_record := jsonb_build_object(
    'agreementId', a.id,
    'consignmentNumber', c.consignment_number,
    'agreementSha256', a.rendered_sha256,
    'legalName', v_name,
    'typedSignature', v_sig,
    'email', a.invited_email,
    'userId', p_user_id,
    'acknowledgments', (select jsonb_object_agg(k, true) from unnest(v_acks) k),
    'channels', jsonb_build_object('website', p_channels -> 'website', 'tcgplayer', p_channels -> 'tcgplayer', 'ebay', p_channels -> 'ebay'),
    'additionalInsurance', p_additional_insurance,
    'signedAt', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'ip', p_ip
  );

  perform set_config('geega.consignment_signing', 'on', true);

  insert into public.consignment_signatures
    (agreement_id, consignment_id, consignor_id, user_id, signer_email, legal_name, typed_signature, acknowledgments,
     channels, additional_insurance, agreement_sha256, record_sha256, signed_at, ip, user_agent)
  values
    (a.id, c.id, p.id, p_user_id, a.invited_email, v_name, v_sig, v_record -> 'acknowledgments',
     v_record -> 'channels', p_additional_insurance, a.rendered_sha256,
     encode(sha256(convert_to(v_record::text, 'UTF8')), 'hex'), v_now, left(p_ip, 100), left(p_user_agent, 400))
  returning id into v_sig_id;

  insert into public.consignment_channel_authorizations (consignment_id, channel, authorized, source, signature_id, recorded_at, recorded_by)
  select c.id, k, (p_channels ->> k)::boolean, 'signature', v_sig_id, v_now, a.invited_email
  from unnest(array['website', 'tcgplayer', 'ebay']) k;

  insert into public.consignment_insurance_elections (consignment_id, additional_insurance, source, signature_id, recorded_at, recorded_by, user_id)
  values (c.id, p_additional_insurance, 'signature', v_sig_id, v_now, a.invited_email, p_user_id);

  update public.consignment_agreements set status = 'signed', signed_at = v_now where id = a.id;
  update public.consignments
     set signed_at = v_now,
         status = case when status in ('draft', 'awaiting_signature') then 'signed' else status end
   where id = c.id;
  if p.user_id is null then
    update public.consignors set user_id = p_user_id where id = p.id;
  end if;

  perform set_config('geega.consignment_signing', '', true);
  return v_sig_id;
end;
$$;

revoke all on function public.consignment_sign_agreement(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.consignment_sign_agreement(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, text, text) to service_role;

-- ============================================================ 3. switching from the account

-- A signed consignor switches between Option A (approve additional insurance)
-- and Option B (decline it). Switching to Option B needs the exact risk
-- wording the consignor confirmed. Only the consignor's own account can
-- switch, and not once the consignment is closed. Choosing what's already in
-- force records nothing. Service role only (the API checks the session).
create or replace function public.consignment_set_insurance_election(
  p_consignment_id uuid,
  p_user_id uuid,
  p_email text,
  p_additional_insurance boolean,
  p_risk_acknowledgment text
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  c public.consignments%rowtype;
  p public.consignors%rowtype;
  v_current boolean;
  v_id uuid;
  v_now timestamptz := now();
  v_ack text := nullif(btrim(coalesce(p_risk_acknowledgment, '')), '');
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_additional_insurance is null then
    raise exception 'Choose whether to approve additional shipping insurance.' using errcode = 'GC038';
  end if;

  select * into c from public.consignments where id = p_consignment_id for update;
  if found then
    select * into p from public.consignors where id = c.consignor_id;
  end if;
  -- Someone else's consignment looks the same as none.
  if not found or p.user_id is distinct from p_user_id then
    raise exception 'That consignment isn''t there.' using errcode = 'GC030';
  end if;
  if c.signed_at is null then
    raise exception 'Sign your agreement first. You choose insurance when you sign.' using errcode = 'GC031';
  end if;
  if c.status = 'closed' then
    raise exception 'This consignment is closed, so there''s nothing left to ship.' using errcode = 'GC031';
  end if;
  if not p_additional_insurance and (v_ack is null or char_length(v_ack) < 10) then
    raise exception 'Confirm that you accept the risk of declining additional insurance.' using errcode = 'GC038';
  end if;

  select e.additional_insurance into v_current
  from public.consignment_insurance_elections e
  where e.consignment_id = c.id
  order by e.recorded_at desc, e.id desc
  limit 1;
  if v_current is not distinct from p_additional_insurance then
    return jsonb_build_object('changed', false, 'additionalInsurance', p_additional_insurance);
  end if;

  insert into public.consignment_insurance_elections
    (consignment_id, additional_insurance, source, recorded_at, recorded_by, user_id, risk_acknowledgment)
  values
    (c.id, p_additional_insurance, 'consignor_request', v_now, lower(btrim(coalesce(p_email, ''))), p_user_id,
     case when p_additional_insurance then null else left(v_ack, 1000) end)
  returning id into v_id;

  return jsonb_build_object(
    'changed', true,
    'additionalInsurance', p_additional_insurance,
    'electionId', v_id,
    'recordedAt', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'consignmentNumber', c.consignment_number
  );
end;
$$;

revoke all on function public.consignment_set_insurance_election(uuid, uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.consignment_set_insurance_election(uuid, uuid, text, boolean, text) to service_role;

-- ============================================================ 4. estimator default

alter table public.consignment_settings alter column estimator_insurance_default set default true;
update public.consignment_settings
   set estimator_insurance_default = true
 where estimator_insurance_default = false
   and updated_by is null;

-- ============================================================ 5. agreement version 1 text

-- Only while version 1 is still the untouched seeded draft: its text, with
-- line endings normalized, hashes to the seed's SHA-256.
update public.consignment_agreement_versions
   set body_md = $agreement$## 1. Parties and definitions

This Consignment Agreement (the "Agreement") is between **[Geega Games legal entity name and form]**, a Missouri business at [business mailing address], St. Louis, Missouri ("Geega Games," "we," "us"), and the person who signs below (the "Consignor," "you"). It takes effect when you sign it electronically (the "Effective Date").

**Agreement version:** {{agreement_version}}. **Consignment ID:** {{consignment_number}}. **Consignor:** {{consignor_name}}.

In this Agreement:

1. **"Consigned Cards"** means the trading cards you deliver to us under this Agreement that we accept in writing after inspection, as listed on your Consignment Inventory Record.
2. **"Consignment Inventory Record"** means the itemized list, available in your Geega Games account, showing each accepted card, its condition as we graded it, its quantity, our estimated value, its listed price and the minimum price you set.
3. **"Sales Channel"** means a place where we may offer a Consigned Card for sale: the Geega Games website (geega-games.com), TCGplayer, or eBay.
4. **"Final Selling Price"** means the price the buyer pays for one individual Consigned Card, after any discount, before sales tax, and not including any shipping charge paid by the buyer.
5. **"Transaction Expenses"** means the actual costs described in Section 4.3 that are attributable to the sale of a Consigned Card.
6. **"Net Sale Amount"** means the Final Selling Price minus Transaction Expenses, calculated under Section 4.
7. **"Commission"** means the amount Geega Games keeps for its services, calculated under Section 4.
8. **"Consignor Proceeds"** means the Net Sale Amount minus the Commission, adjusted as this Agreement allows.
9. **"Delivery"** means the date the carrier's tracking shows a sold card's package was delivered to the buyer, or the date the buyer received it in person.
10. **"Business Day"** means Monday through Friday, excluding U.S. federal holidays.
11. **"Central Time"** means the prevailing time in St. Louis, Missouri.

## 2. Ownership, condition, and delivery of cards to Geega Games

**2.1 You keep ownership until a card sells.** Consigned Cards remain your property until they are sold to a buyer. Geega Games holds them as your agent for sale. We do not buy them, and we will not trade them, use them as trade credit, lend them, pledge them as collateral, or treat them as our inventory. When a card sells, title passes directly from you to the buyer.

**2.2 Sale only, never trades.** Consigned Cards are offered for sale for money only. They are never available in the Geega Games trade program, never exchanged for other cards, and never used to settle a trade, even when we also own copies of the same card.

**2.3 Your promises about the cards.** You confirm that:

1. you own each card outright, or are legally authorized to consign it;
2. no other person, lender or estate has a claim to it;
3. to your knowledge, each card is authentic and not counterfeit, proxied, altered, or stolen; and
4. any description you give us is accurate to the best of your knowledge.

If any of these is untrue, we may remove the affected card from sale and return it to you at your expense, and you are responsible for resulting buyer refunds and costs.

**2.4 Shipping cards to us: your choice, your risk.** You choose how to send your cards to us, and you pay for that shipping, including any insurance, unless we agree otherwise in writing. Whether to insure that package is your decision. Until our records show we received the package, the cards in it are entirely at your risk: if the package is lost, stolen, or damaged on the way, Geega Games owes you nothing for it, and those cards never become Consigned Cards. **We strongly recommend a tracked service insured for the full value of the cards, with each card in a sleeve and top-loader inside a rigid package.** Any insurance claim for that package is yours to file with the carrier. We will help where we can, for example by confirming that a package never arrived. If a package arrives damaged, we will photograph it and its contents before inspection and send you the photos. We will confirm receipt by email.

**2.5 Inspection and acceptance.** After receipt, we inspect each card for identity, printing, finish (foil or nonfoil), authenticity and condition. Our condition grading uses the TCGplayer condition guidelines (Near Mint, Lightly Played, Moderately Played, Heavily Played, Damaged). Your descriptions, quantities and grades are not binding on us until we accept them. We may decline any card, including cards below our minimum accepted value of {{min_card_value}} per card, cards we believe are inauthentic, or cards we do not expect to sell. We will post each accepted card to your Consignment Inventory Record with its condition and our estimated value, and return declined cards to you under Section 7.

**2.6 Condition disagreements.** If you disagree with our grading, tell us within 7 days of the Consignment Inventory Record being posted. We will review the card and send photos. If we still disagree, you may have the card returned under Section 7 instead of listing it.

**2.7 Care and custody.** While Consigned Cards are in our possession, we will store them securely and with reasonable care, kept separate in our records from cards we own. Section 8 describes our responsibility for loss or damage while cards are in our possession.

**2.8 Your minimum price.** After we post a card's condition and our estimated value, you set its minimum price in your account: the lowest price, per card, that you'll accept from a buyer. **Your minimum doesn't include fees.** Marketplace fees, payment processing, postage, any insurance and our Commission are deducted from the sale under Section 4, so your Consignor Proceeds from a sale at your minimum will be less than the minimum. Your account shows an estimate of what you'd receive at the minimum you enter. We won't list or sell a card until you set its minimum, and we won't sell it below that minimum (Section 3.5). You may change the minimum for any card that hasn't sold, at any time, in your account; a change applies to sales made after you make it, and if your new minimum is above the card's listed price, we raise the listing to match. Our estimated value is an estimate, not a promise of any price; a minimum well above it may mean a card sells slowly or not at all, and we may suggest a different minimum or return the card under Section 7. If you haven't set a card's minimum within 30 days after we ask, we may return it to you under Section 7.4.

## 3. Sales channels and pricing

**3.1 You choose each channel separately.** We will offer Consigned Cards only on the Sales Channels you approve when you sign. For each channel you answer Yes or No. We will never list, sell or offer a Consigned Card on a channel you declined.

**3.2 Fee disclosures.** Each channel charges its own fees, and those fees are Transaction Expenses that reduce the Net Sale Amount. The rates below are the schedule in effect when you sign, recorded with this Agreement. They are estimates of what the channel charges: the amount deducted is always the fee the channel actually charged on that sale, never more.

{{fee_table}}

**3.3 Channel answers.** Your Yes or No answer for each channel is recorded with your signature. You may withdraw approval for a channel at any time by notice in your account or by email. We will remove listings from that channel within 2 Business Days. A sale already made before removal stands. Adding a channel you previously declined requires your new written approval.

**3.4 Fee changes.** Marketplaces change their fees. When a channel's fees change, we will apply the channel's actual fee on each sale, and we will update the disclosed estimate in your account. If a change increases that channel's fees by more than 1 percentage point or $0.25 per order, we will notify you at least 14 days before listing more of your cards there, and you may withdraw that channel under Section 3.3.

**3.5 Pricing authorization.** You authorize Geega Games to set and adjust the listing price of each Consigned Card using current market data, including TCGplayer Market Price, recent sales and condition. We will not sell a card below the minimum price you set under Section 2.8, unless you approve a lower price in writing. Different channels may show different prices for the same card. We do not guarantee any card will sell, or sell at any price.

**3.6 Listings on outside marketplaces.** Listings on TCGplayer and eBay are created and managed by Geega Games under its own seller accounts. A Consigned Card may be listed on more than one approved channel at once. When it sells on one, we remove it from the others promptly. If a card sells on two channels before removal, we will cancel one sale and the costs of that cancellation are ours, not yours.

## 4. Commission and how your proceeds are calculated

**4.1 Commission rates.** Geega Games' Commission is a percentage of the Net Sale Amount of each individual card:

{{commission_table}}

The rate is chosen by that one card's Final Selling Price before any deduction. Cards in the same order are each assessed on their own price, not the order total. These rates apply for the life of this Agreement and can change only under Section 8.5.

**4.2 The calculation.** For each sold card: Final Selling Price, minus Transaction Expenses (Section 4.3), equals the Net Sale Amount. The Net Sale Amount, minus the Commission (the rate from Section 4.1 times the Net Sale Amount), equals the Consignor Proceeds.

**4.3 Transaction Expenses.** Only these actual costs may be deducted, and only to the extent attributable to your card:

1. the marketplace fee the Sales Channel actually charged;
2. payment processing fees actually charged, unless the channel's fee already includes processing (eBay does), in which case no separate processing fee is deducted;
3. outbound postage actually paid to ship the card to the buyer, minus any shipping charge the buyer paid (Section 4.4);
4. the actual premium for additional shipping insurance, only if you approved additional insurance under Section 5.3; and
5. any other expense you specifically approve in writing for that sale.

We do not deduct packaging supplies, labor, storage, photography, listing time, or our general overhead. No expense is deducted twice.

**4.4 Buyer-paid shipping.** When a buyer pays a shipping charge, that charge is credited against the postage for that package before postage is allocated to any card. If the buyer's shipping charge exceeds the postage, the excess is not added to your proceeds and is not deducted from them.

**4.5 Orders with more than one card.** When one order or package holds several cards (yours, other consignors', or ours), order-level and package-level costs are allocated to each card in proportion to its Final Selling Price compared with the total of all card prices in that order or package. This applies to per-order fees, postage after the buyer-shipping credit, and insurance premiums. Rounding differences of a cent go to the highest-priced card.

**4.6 Rounding and floor.** All amounts are calculated in U.S. dollars and rounded to the nearest cent, with half-cents rounded up. If Transaction Expenses exceed the Final Selling Price, the Net Sale Amount is zero, no Commission is charged, and you owe us nothing for that sale.

**4.7 Example (website sale, estimate only).** A card sells for $200.00 on the Geega Games website, with $6.00 processing, $5.00 postage and $4.50 additional insurance. Net Sale Amount = $200.00 − $15.50 = $184.50. The card sold above $150.00, so the Commission is 10% × $184.50 = $18.45. Consignor Proceeds = **$166.05**. Your actual proceeds use the actual expenses of the actual sale.

**4.8 Estimates are not promises.** Any payout estimate or calculator we provide is for information only. Your proceeds are calculated after each sale from that sale's actual expenses and recorded in your account statement. A later change to estimated rates never changes proceeds already calculated.

## 5. Shipping risk, insurance, and carrier loss

**5.1 Shipping risk is yours.** Your cards travel at your risk every time they are shipped: when you send them to us (Section 2.4), when we ship a sold card to its buyer, and when we return cards to you (Section 7.4). Geega Games is not an insurer and does not guarantee any shipment. If a package holding your cards is lost, stolen, or damaged in transit, the only money available to cover the loss is any carrier insurance on that package. Except for the losses we cause ourselves, listed in Section 5.6, any loss that insurance does not pay for is yours, not ours. **For that reason, we strongly recommend insuring every shipment of your cards for their full value.**

**5.2 How we ship.** For domestic sales we normally ship with {{insurance_service}}, which ordinarily includes insurance up to {{included_coverage}} for eligible shipments. We may use another service when it suits the sale better, such as a bubble mailer with tracking or Priority Mail for higher-value packages. Postage is a Transaction Expense under Section 4.3. On TCGplayer and eBay, the channel's shipping rules may control how a card is shipped.

**5.3 Your insurance election.** For packages we ship to buyers, you choose one of these when you sign. Neither is pre-selected, but we strongly recommend Option A.

- **Option A (recommended): Approve additional insurance.** When a package containing your card is worth more than the coverage included with the shipping service, we will buy additional USPS insurance up to the package's value. Packages worth no more than the included coverage cost nothing extra. The actual premium is a Transaction Expense, allocated under Section 4.5. It reduces your Net Sale Amount, and so your proceeds, by roughly the premium less the Commission on it.
- **Option B: Decline additional insurance and accept the risk.** We will rely only on the coverage automatically included with the shipping service. If a package is lost or damaged in transit and its value is more than that coverage, you alone bear the entire uncovered loss of your card, as described in Section 5.5. You may receive nothing at all for a card that sold and was lost, and Geega Games will not make up any part of the difference. If you choose Option B, you must also confirm separately that you accept this risk.

You may switch between Option A and Option B at any time in your account. Your election applies to every package we ship after you make it, until you switch again. Each switch to Option B requires you to confirm again that you accept the risk.

**5.4 How insurance is calculated.** Insurance is bought for the whole package based on the total value of all cards in it, not separately for each card. No additional insurance is bought when included coverage already covers the package. The premium is the rate USPS charges when the label is bought, under its published price schedule then in effect, and is allocated across the cards in that package under Section 4.5. Packages worth more than USPS's maximum insurable amount, or ineligible for insurance, are reviewed by us before shipping and we may ship them by a different service. Insurance does not guarantee that a carrier will approve a claim or pay the full amount.

**5.5 Lost or damaged shipments.** If the carrier loses or damages a package containing your sold card, and the buyer receives a refund:

1. the sale is reversed, and no Commission is charged on it;
2. we file a claim with the carrier for every package where coverage applies, within the carrier's deadlines, and pursue it with reasonable diligence;
3. any claim payment received for your card, up to its Final Selling Price, is treated as the sale price and settled to you under Section 4, as if the card had sold; and
4. any loss above the coverage and claim payment received for your card is borne entirely by you, unless Section 5.6 applies.

If the card is damaged but returned to us, we will give you the choice to relist it at its new grade or have it returned to you.

**5.6 Losses Geega Games is responsible for.** Sections 5.1 and 5.5 do not apply when a loss or damage in transit results from our own negligence or misconduct, including improper packaging, a wrong address we entered, failing to buy insurance you approved or paid for, or failing to file a claim on time. In that case we will pay you the Consignor Proceeds you would have received on the original sale or, for a card we were returning to you, the amount described in Section 8.1. This is the only exception to Section 5.1. Nothing in this Agreement limits our responsibility for our own negligence, fraud, or willful misconduct.

**5.7 Records.** For each shipment we record the tracking number, carrier, service, declared package value, insurance purchased and its cost, and any claim and its outcome. These records are visible in your account for shipments containing your cards.

## 6. Buyer inspection, payouts, refunds, and chargebacks

**6.1 Buyer inspection period.** Each sold card has a buyer inspection period of {{inspection_days}} calendar days. It starts the calendar day after Delivery and ends at 11:59 p.m. Central Time on the last of those days. For example, with a five-day period, a card delivered on a Monday has an inspection period of Tuesday through Saturday, ending Saturday at 11:59 p.m. Central Time.

**6.2 When you are paid.** Your Consignor Proceeds for a card become due when all of these are true: the inspection period has ended; the buyer's payment has settled to Geega Games (for TCGplayer and eBay, when the marketplace has released the funds to us); and no unresolved buyer complaint, return request, or dispute is pending for that card. We will initiate payment by the next Business Day after proceeds become due. In the example above, payment would be initiated on the following Monday, the next Business Day.

**6.3 How you are paid.** We pay by the method you choose in your account from the methods we offer: {{payout_methods}}. We may combine several cards' proceeds into one payment. Each payment comes with a statement listing every card, its Final Selling Price, each Transaction Expense, the Commission, and the proceeds. A payment is complete only when the payment provider confirms it was sent. You are responsible for giving us accurate payment details. If a payment fails or is returned, we will contact you and resend it once corrected.

**6.4 Holds limited to the affected card.** If a buyer reports a problem with a card within its inspection period, or files a dispute, we hold only the proceeds for that card while we review it. Your other proceeds are paid on schedule. We will tell you about the hold and the reason within 2 Business Days.

**6.5 Refunds and returns.** If a buyer is refunded for a Consigned Card (for example because it was misdescribed, counterfeit, not as graded, or under a channel's buyer-protection rules):

1. if the card comes back to us undamaged, it returns to your inventory and may be relisted, and the sale is reversed with no Commission;
2. if the refund results from our error, such as our grading, our listing, or the wrong card shipped, we bear the refund costs and any non-refundable fees; and
3. if the refund results from the card itself not matching your representations under Section 2.3, the non-refundable fees and return costs of that sale are deducted from your future proceeds or billed to you.

**6.6 Chargebacks and late claims.** Buyers may keep rights after the inspection period ends, such as card-network chargebacks and marketplace guarantees. The inspection period does not take those rights away. If, after you have been paid, a buyer obtains a chargeback or refund for a reason described in Section 6.5(3), we may deduct the amount paid to you for that card from your future proceeds, or invoice you if no proceeds remain. We will send you the documentation first. We absorb chargebacks caused by fraud we should reasonably have detected, or by our own error.

**6.7 Disputes with us.** If you disagree with a statement, tell us within 60 days of receiving it. We will review the transaction records with you and correct any error.

## 7. Term, termination, and return of unsold cards

**7.1 Initial term.** The initial consignment term is {{initial_term_days}} calendar days, starting on the date we first list your accepted cards for sale. Cards from later shipments under this Agreement share the same term. Your account shows the start and expiration dates.

**7.2 Month-to-month after the initial term.** When the initial term ends, this Agreement continues month to month on the same terms until either of us ends it.

**7.3 Ending the Agreement.** You may end this Agreement, or withdraw specific cards, at any time by request in your account or by email. During the initial term, we may end it on 14 days' notice. After the initial term, either of us may end it on 14 days' notice. We may end it immediately if you breach Section 2.3. Ending the Agreement does not cancel sales already made, which are settled under Sections 4 and 6.

**7.4 Return of unsold cards.** When you ask for cards back, or the Agreement ends:

1. we remove the cards from every Sales Channel within 2 Business Days;
2. any card already sold, or committed to a sale awaiting shipment, delivery or the end of its inspection period, stays committed to that sale and is settled under Section 6; it is not returned;
3. we send you the return shipping cost, including insurance for the cards' value unless you decline it, and you pay it before we ship, unless the return is because we ended the Agreement without cause, in which case we pay it;
4. we ship the cards by a tracked service, insured for their value unless you tell us in writing not to insure them. Returned cards travel at your risk under Section 5.1: if you decline return insurance, any loss or damage in transit is entirely yours, except as stated in Section 5.6. We strongly recommend insuring returns; and
5. we confirm the shipment and tracking by email.

Declined cards from Section 2.5 are returned the same way.

**7.5 Unclaimed cards.** If you do not pay return shipping or give a valid address within 60 days after we ask, we will send at least two more notices over the next 60 days to every email and address we have for you. After that period we may handle the cards as the law allows for unclaimed property. [Attorney: confirm Missouri's rules for consigned goods left unclaimed, including Mo. Rev. Stat. ch. 447, and revise.]

## 8. Liability, taxes, records, and changes

**8.1 Loss or damage in our possession.** If a Consigned Card is lost, stolen or damaged while in our possession (after we receive it and before it is handed to a carrier for a buyer or for return to you), we will pay you, at your choice, the card's then-current TCGplayer Market Price for its graded condition, or the amount you would have received had it sold at its listed price, less any proceeds already paid for it. [Attorney: confirm whether a business insurance policy covers consigned goods and align this section with it.]

**8.2 Limit on our liability.** Except as stated in Sections 5.6 and 8.1, and except for our negligence, fraud, or willful misconduct, our total liability to you for any claim about a Consigned Card is limited to the amount stated in Section 8.1 for that card. Neither of us is liable to the other for indirect, lost-profit or consequential damages. We do not promise that any card will sell, sell by any date, or sell at any price.

**8.3 Taxes.** We collect and remit any sales tax due on sales we make, as required by the states where buyers are located and by the marketplaces. Sales tax is never part of your proceeds. You are responsible for any income tax on your proceeds. If the law requires us to report payments to you to a tax authority, you agree to provide the information we need, such as a Form W-9, and we may withhold payment until you do. [Attorney/accountant: confirm Form 1099 reporting thresholds that apply to consignment payouts made directly, and by PayPal, Venmo, or Zelle.]

**8.4 Records and statements.** We keep records of every Consigned Card's receipt, grade, listing, sale, expenses, Commission, payment, shipment and return for at least 7 years. You can see your records and download statements and this signed Agreement in your Geega Games account at any time while it is open, and you may request copies by email for the full retention period.

**8.5 Changes to this Agreement.** Your signed Agreement does not change without your consent. If we want to change a term, such as the Commission rates, the inspection period, the term, or how expenses are deducted, we will send you the new version and a summary of what changed. The new version applies only after you sign it, and only to sales made after you sign it. If you do not sign it, your current Agreement continues to apply until either of us ends it under Section 7.3. Marketplace fee changes are handled under Section 3.4 and are not changes to this Agreement.

**8.6 Notices.** We send notices to the email address in your account. You send notices through your account or to {{support_email}}. Notices take effect when sent, unless returned as undeliverable.

**8.7 Whole agreement.** This Agreement, with your elections, acknowledgments, and Consignment Inventory Record, is the entire agreement between us about Consigned Cards. If a court finds part of it unenforceable, the rest remains in effect. You may not assign this Agreement without our written consent.

## 9. Governing law, interstate consignments, and electronic signatures

**9.1 Governing law.** This Agreement is governed by the laws of the State of Missouri, without regard to its conflict-of-law rules, and by applicable federal law. Cards are delivered to, held in, and sold from Missouri.

**9.2 Where disputes are resolved.** Each of us agrees to try to resolve any dispute informally first, by written notice and at least 30 days of good-faith discussion. Any lawsuit must be brought in the state or federal courts located in St. Louis County or the City of St. Louis, Missouri, except that either of us may bring a claim in small claims court in the county where the Consignor lives, if the claim qualifies. [Attorney: decide whether to add arbitration or a class-action waiver, and confirm enforceability against consumers in other states.]

**9.3 Consignors in other states.** We accept consignors anywhere in the United States. Choosing Missouri law does not take away any protection the law of your home state gives you that cannot be waived by contract. [Attorney: review any state consignment or consumer-protection statutes for the states where most consignors live.]

**9.4 Consent to electronic records and signatures.** Before signing, you are asked to consent to do business electronically. By consenting, you agree that this Agreement, notices, statements and other records may be provided to you electronically, and that your electronic signature has the same effect as a handwritten one under the federal Electronic Signatures in Global and National Commerce Act (15 U.S.C. § 7001 et seq.) and the Missouri Uniform Electronic Transactions Act (Mo. Rev. Stat. §§ 432.200–432.295). You also confirm that:

1. you can open and save PDF files, and have a working email address and a current web browser;
2. you may request a paper copy of this Agreement or any record at no charge by emailing {{support_email}};
3. you may withdraw your consent to electronic records at any time by email; withdrawing consent does not affect records already provided, and we will then send records on paper or end the Agreement under Section 7.3; and
4. you must keep your email address current in your account.

**9.5 What we record when you sign.** When you sign, we record and keep with this Agreement: the full text and version number shown to you; your typed full legal name as your signature; each acknowledgment and election you made; the date and time; your account identity and the email address used; and technical information about the signing session, including IP address and browser details. We generate a PDF of the signed Agreement containing this information and a cryptographic fingerprint (SHA-256 hash) of its contents, so later alteration can be detected. A copy is emailed to you and stays available in your account.$agreement$,
       change_summary = 'First version, drafted for attorney review. Revised: shipping risk is the consignor''s, and insurance is strongly recommended (Sections 2.4, 5 and 7.4); the inspection example uses 5 days (Section 6); the consignor sets each card''s minimum price after inspection (Sections 2.8 and 3.5).'
 where version_number = 1
   and status = 'draft'
   and encode(sha256(convert_to(replace(body_md, E'\r\n', E'\n'), 'UTF8')), 'hex') = '311ec6794270c8c3e8999cae699f29c5598e58f34ac34a984724d68687b34f89';
