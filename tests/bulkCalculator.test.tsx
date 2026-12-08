// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RouterProvider } from "../src/store/lib/router";
import BulkCountTool from "../src/store/components/bulk/BulkCountTool";
import BulkValueEstimate from "../src/store/components/bulk/BulkValueEstimate";
import PostageCheck from "../src/store/components/bulk/PostageCheck";
import { NO_BULK_RATES } from "../src/store/lib/bulkBuying";

afterEach(cleanup);

describe("counting cards", () => {
  it("turns a weight into a count, and carries it to the form", async () => {
    const user = userEvent.setup();
    const onCount = vi.fn();
    render(<RouterProvider><BulkCountTool onCount={onCount} /></RouterProvider>);
    await user.type(screen.getByLabelText(/weight of the cards/i), "40");
    expect(screen.getByText("10,000")).toBeTruthy();
    expect(onCount).toHaveBeenLastCalledWith(10000);
    expect(screen.getByRole("link", { name: /get an offer/i }).getAttribute("href")).toBe(
      "/sell-bulk-mtg-cards?cards=10000#quick-quote",
    );
  });

  it("works from boxes too", async () => {
    const user = userEvent.setup();
    render(<RouterProvider><BulkCountTool onCount={() => {}} /></RouterProvider>);
    await user.click(screen.getByRole("radio", { name: "Count the boxes" }));
    await user.type(screen.getByLabelText("How many boxes?"), "2");
    await user.selectOptions(screen.getByLabelText("How full?"), "50");
    expect(screen.getByText("5,000")).toBeTruthy();
  });
});

describe("is it worth shipping?", () => {
  async function check(rate: string, postage: string) {
    const user = userEvent.setup();
    render(<PostageCheck cards={5000} />);
    await user.type(screen.getByLabelText(/offer per 1,000/i), rate);
    await user.type(screen.getByLabelText(/total postage/i), postage);
  }
  it("shows what's left", async () => {
    await check("5", "20");
    expect(screen.getByText("$5.00")).toBeTruthy();
    expect(screen.getByText(/More than half goes to the carrier/)).toBeTruthy();
  });
  it("says when it isn't", async () => {
    await check("2", "20");
    expect(screen.getByText("Not worth mailing")).toBeTruthy();
    expect(screen.getByText(/\$10\.00 more than the \$10\.00/)).toBeTruthy();
  });
});

describe("the value estimate", () => {
  const on = { ...NO_BULK_RATES, estimatorEnabled: true, rates: [{ category: "commons_uncommons" as const, ratePerThousandCents: 400 }], minimumCards: 1000 };

  it("isn't there until the owner turns it on", () => {
    const { container } = render(<RouterProvider><BulkValueEstimate rates={NO_BULK_RATES} /></RouterProvider>);
    expect(container.innerHTML).toBe("");
  });

  it("adds up the owner's rates, and says it isn't an offer", async () => {
    const user = userEvent.setup();
    render(<RouterProvider><BulkValueEstimate rates={on} /></RouterProvider>);
    expect(screen.queryByLabelText(/bulk rares/i)).toBeNull(); // not a rate the owner set
    await user.type(screen.getByLabelText(/commons & uncommons/i), "500");
    expect(screen.getByText("$2.00")).toBeTruthy();
    expect(screen.getByText(/lots of 1,000 cards or more/)).toBeTruthy();
    expect(screen.getByText(/An estimate, not an offer/)).toBeTruthy();
  });
});
