// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../src/admin/components/ui/ToastProvider";
import { NAV_ITEMS, SECTION_TITLES } from "../src/admin/components/layout/nav";

const repo = vi.hoisted(() => ({ load: vi.fn(), bulkRates: vi.fn(), saveBulkRates: vi.fn() }));
vi.mock("../src/admin/repositories/acquisitions.supabase", () => ({ acquisitionsRepository: repo }));

const { AcquisitionsPage } = await import("../src/admin/pages/acquisitions/AcquisitionsPage");

const renderPage = () =>
  render(
    <ToastProvider>
      <AcquisitionsPage />
    </ToastProvider>,
  );

const CATEGORIES = ["commons_uncommons", "rares", "mythics", "foils", "basic_lands", "unsorted"];
const unset = {
  rates: CATEGORIES.map((category) => ({ category, ratePerThousandCents: null, active: false })),
  estimatorEnabled: false,
  minimumCards: null,
  shippingNote: null,
};
const lead = {
  status: "completed",
  offerSentAt: "2026-12-01",
  offerValueCents: 30000,
  purchaseAmountCents: 28000,
  acquisitionCostCents: 2000,
  expectedResaleCents: 60000,
  realizedRevenueCents: null,
  source: { referrerHost: "www.google.com", landingPath: "/sell-bulk-mtg-cards" },
};

beforeEach(() => {
  repo.load.mockReset().mockResolvedValue({
    leads: [lead],
    visits: { sources: [{ referrerHost: "google.com", utmSource: null, visits: 20 }], pages: [] },
    formStarts: 4,
  });
  repo.bulkRates.mockReset().mockResolvedValue(unset);
  repo.saveBulkRates.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Acquisitions", () => {
  it("is in the admin nav", () => {
    expect(NAV_ITEMS.some((n) => n.key === "acquisitions")).toBe(true);
    expect(SECTION_TITLES.acquisitions).toBe("Acquisitions");
  });

  it("shows the path from visit to profit, by source", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Acquisitions by source" });
    expect(within(table).getByText("Google")).toBeTruthy();
    expect(within(table).getAllByText("$300.00").length).toBeGreaterThan(0);
    expect(screen.getByText("20% of visits")).toBeTruthy(); // 4 of 20 started a form
  });

  it("still shows leads before the database update has run", async () => {
    repo.load.mockResolvedValue({ leads: [lead], visits: null, formStarts: null });
    renderPage();
    expect(await screen.findByText(/once the bulk buying database update has been run/)).toBeTruthy();
    expect(screen.getByRole("table", { name: "Acquisitions by source" })).toBeTruthy();
  });
});

describe("Bulk rates", () => {
  async function open() {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: "Bulk rates" }));
    await screen.findByLabelText("Commons & uncommons: $ per 1,000");
    return user;
  }

  it("starts with nothing set and nothing shown", async () => {
    await open();
    expect((screen.getByLabelText("Commons & uncommons: $ per 1,000") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Show the value estimate on the site") as HTMLInputElement).checked).toBe(false);
  });

  it("won't turn the estimate on without a rate", async () => {
    const user = await open();
    await user.click(screen.getByLabelText("Show the value estimate on the site"));
    await user.click(screen.getByRole("button", { name: "Save bulk rates" }));
    expect(screen.getByRole("alert").textContent).toMatch(/at least one rate/);
    expect(repo.saveBulkRates).not.toHaveBeenCalled();
  });

  it("saves the owner's rates", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Commons & uncommons: $ per 1,000"), "4");
    await user.click(screen.getByLabelText("Show commons & uncommons"));
    await user.click(screen.getByLabelText("Show the value estimate on the site"));
    await user.click(screen.getByRole("button", { name: "Save bulk rates" }));
    expect(repo.saveBulkRates).toHaveBeenCalledWith(
      expect.objectContaining({
        estimatorEnabled: true,
        rates: expect.arrayContaining([{ category: "commons_uncommons", ratePerThousandCents: 400, active: true }]),
      }),
    );
  });

  it("says so when the database update hasn't run", async () => {
    repo.bulkRates.mockResolvedValue(null);
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: "Bulk rates" }));
    expect(await screen.findByText(/ready to set once the bulk buying database update/)).toBeTruthy();
  });
});
