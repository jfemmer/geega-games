import { useEffect, useState } from "react";
import { PageHeader } from "../components/layout/PageHeader";
import { SectionCard } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { TextArea, TextField } from "../components/ui/Field";
import { Badge } from "../components/ui/Badge";
import { useToast } from "../hooks/useToast";
import { adminFetch } from "../repositories/apiClient";
import {
  MAX_ORDER_LINES_CEILING,
  MIN_ORDER_LINES,
  isValidOrderLineLimit,
} from "../../store/lib/orderLimits";

// Checkout Settings: the most different cards one online order may have.
// Saved in store_settings.max_order_lines through
// /api/admin/checkout-settings; checkout enforces it in the database, and the
// cart and checkout page warn customers who are over it.
//
// And local pickup: while it's on, signed-in customers can choose to pick
// their order up and pay in person (Venmo or cash) instead of shipping. Their
// order waits on the Orders page ("Awaiting payment") with its cards held
// until it's marked paid or cancelled. Turning it off stops new pickup orders
// at once; open ones stay. (store_settings.local_pickup_enabled / _note)

/** The longest pickup note (store_settings_local_pickup_note_length). */
const PICKUP_NOTE_MAX = 500;

type SettingsResponse = {
  settings: {
    maxOrderLines: number;
    updatedAt: string;
    /** Missing from an older server: read as off. */
    localPickup?: { enabled: boolean; note: string };
  };
  /** Signed-in customers' carts against the limit (null if they couldn't be counted). */
  carts: { largestLines: number; overLimit: number } | null;
};

const ENDPOINT = "/api/admin/checkout-settings";
const fmt = (n: number) => n.toLocaleString("en-US");

export function CheckoutSettingsPage() {
  const toast = useToast();
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pickupEnabled, setPickupEnabled] = useState(false);
  const [pickupNote, setPickupNote] = useState("");
  const [savingPickup, setSavingPickup] = useState(false);

  function apply(next: SettingsResponse) {
    setData(next);
    setValue(String(next.settings.maxOrderLines));
    setPickupEnabled(next.settings.localPickup?.enabled === true);
    setPickupNote(next.settings.localPickup?.note ?? "");
  }

  useEffect(() => {
    (async () => {
      try {
        apply(await adminFetch<SettingsResponse>(ENDPOINT, { method: "GET" }));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Could not load checkout settings.");
      } finally {
        setLoading(false);
      }
    })();
    // toast is stable (ToastProvider memoizes it), so this loads once.
  }, [toast]);

  const savedPickup = data?.settings.localPickup ?? { enabled: false, note: "" };
  const pickupNoteTooLong = pickupNote.trim().length > PICKUP_NOTE_MAX;
  const pickupChanged =
    data != null && (pickupEnabled !== savedPickup.enabled || pickupNote.trim() !== savedPickup.note);

  async function savePickup() {
    if (pickupNoteTooLong) return;
    setSavingPickup(true);
    try {
      const next = await adminFetch<SettingsResponse>(ENDPOINT, {
        method: "PUT",
        body: { localPickup: { enabled: pickupEnabled, note: pickupNote.trim() } },
      });
      // Only the pickup fields: an unsaved order-limit edit stays as typed.
      setData(next);
      setPickupEnabled(next.settings.localPickup?.enabled === true);
      setPickupNote(next.settings.localPickup?.note ?? "");
      toast.success(
        next.settings.localPickup?.enabled
          ? "Local pickup is on: signed-in customers can choose it at checkout."
          : "Local pickup is off. Open pickup orders stay on the Orders page.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save local pickup.");
    } finally {
      setSavingPickup(false);
    }
  }

  const parsed = value.trim() === "" ? Number.NaN : Number(value);
  const valid = isValidOrderLineLimit(parsed);
  const changed = data != null && valid && parsed !== data.settings.maxOrderLines;
  const error =
    value.trim() !== "" && !valid
      ? `Enter a whole number from ${MIN_ORDER_LINES} to ${fmt(MAX_ORDER_LINES_CEILING)}.`
      : undefined;

  async function save() {
    if (!valid) return;
    setSaving(true);
    try {
      const next = await adminFetch<SettingsResponse>(ENDPOINT, { method: "PUT", body: { maxOrderLines: parsed } });
      // Only the order limit: an unsaved pickup edit stays as typed.
      setData(next);
      setValue(String(next.settings.maxOrderLines));
      toast.success(`Orders can now have up to ${fmt(parsed)} different cards.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save checkout settings.");
    } finally {
      setSaving(false);
    }
  }

  const limit = data?.settings.maxOrderLines;
  const carts = data?.carts ?? null;

  return (
    <div className="gg-page">
      <PageHeader
        title="Checkout Settings"
        description="Rules for online orders. Changes apply to the next checkout; the register is not affected."
      />

      <div className="gg-sale-admin-grid">
        <SectionCard title="Order size">
          <form
            className="gg-sale-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (changed) void save();
            }}
          >
            <TextField
              label="Most different cards in one order"
              type="number"
              inputMode="numeric"
              min={MIN_ORDER_LINES}
              max={MAX_ORDER_LINES_CEILING}
              step={1}
              value={value}
              disabled={loading}
              onChange={(e) => setValue(e.target.value)}
              error={error}
              hint={`Counts different cards, not copies: 4 copies of one card count as 1. From ${MIN_ORDER_LINES} to ${fmt(MAX_ORDER_LINES_CEILING)}. A customer over the limit is told how many cards to remove, in their cart and at checkout.`}
            />
            <div className="gg-btn-row">
              <Button type="submit" variant="primary" icon="check" loading={saving} disabled={loading || saving || !changed}>
                Save
              </Button>
              {changed && (
                <Button type="button" variant="ghost" disabled={saving} onClick={() => data && setValue(String(data.settings.maxOrderLines))}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        </SectionCard>

        <SectionCard title="Local pickup">
          <form
            className="gg-sale-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (pickupChanged && !pickupNoteTooLong) void savePickup();
            }}
          >
            <label className="gg-check">
              <input
                type="checkbox"
                checked={pickupEnabled}
                disabled={loading}
                onChange={(e) => setPickupEnabled(e.target.checked)}
              />
              Let signed-in customers choose local pickup (pay in person)
            </label>
            <TextArea
              label="Note for customers who choose pickup"
              rows={3}
              maxLength={PICKUP_NOTE_MAX}
              value={pickupNote}
              disabled={loading}
              placeholder="e.g. Venmo @your-handle with your order number. Pick up at the shop, Tue–Sat 11–6."
              onChange={(e) => setPickupNote(e.target.value)}
              error={pickupNoteTooLong ? `Keep it to ${PICKUP_NOTE_MAX} characters.` : undefined}
              hint="Shown at checkout and on the order confirmation page. Pickup orders have no shipping and no online payment: their cards are held until you mark the order paid (Venmo or cash) or cancel it on the Orders page."
            />
            <div className="gg-btn-row">
              <Button
                type="submit"
                variant="primary"
                icon="check"
                loading={savingPickup}
                disabled={loading || savingPickup || !pickupChanged || pickupNoteTooLong}
              >
                Save pickup settings
              </Button>
              {pickupChanged && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={savingPickup}
                  onClick={() => {
                    setPickupEnabled(savedPickup.enabled);
                    setPickupNote(savedPickup.note);
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
          </form>
        </SectionCard>

        <SectionCard title="Right now">
          {loading ? (
            <p className="gg-muted">Loading…</p>
          ) : limit == null ? (
            <p className="gg-muted">Couldn&rsquo;t load the current setting.</p>
          ) : (
            <div className="gg-sale-status">
              <div className="gg-sale-status__top">
                {carts && carts.overLimit > 0 ? (
                  <Badge tone="warning" dot>
                    {carts.overLimit === 1 ? "1 cart is over the limit" : `${fmt(carts.overLimit)} carts are over the limit`}
                  </Badge>
                ) : (
                  <Badge tone="success" dot>Every cart fits</Badge>
                )}
              </div>
              <h3>Orders can have up to {fmt(limit)} different cards.</h3>
              <p>
                Local pickup is <strong>{savedPickup.enabled ? "on" : "off"}</strong>
                {savedPickup.enabled ? ": customers can choose it at checkout." : "."}
              </p>
              {carts && carts.overLimit > 0 && (
                <p>
                  {carts.overLimit === 1 ? "That customer can’t" : "Those customers can’t"} check out until the
                  limit is at least {fmt(carts.largestLines)} or they remove cards.
                </p>
              )}
              <dl className="gg-sale-status__details">
                <div>
                  <dt>Biggest cart</dt>
                  <dd>{carts ? `${fmt(carts.largestLines)} different cards` : "Couldn’t count carts"}</dd>
                </div>
                {data && (
                  <div>
                    <dt>Last changed</dt>
                    <dd>{new Date(data.settings.updatedAt).toLocaleString()}</dd>
                  </div>
                )}
              </dl>
              <p className="gg-muted" style={{ fontSize: "0.8rem" }}>
                Counts signed-in customers&rsquo; carts. Guests&rsquo; carts are kept in their browsers.
              </p>
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
