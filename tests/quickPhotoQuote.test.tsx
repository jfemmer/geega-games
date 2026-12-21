// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../src/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getSession: async () => ({ data: { session: null } }) },
  },
}));

// Seller-form progress tracking (formTracking.ts) reads who is signed in and
// reports through sendTrackingEvent: a signed-out visitor here, with the
// reports captured instead of sent.
const tracked = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("../src/store/lib/AuthContext", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock("../src/store/lib/pageViews", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/store/lib/pageViews")>();
  return { ...actual, sendTrackingEvent: (e: Record<string, unknown>) => tracked.push(e) };
});

const { default: QuickPhotoQuote } = await import("../src/store/components/QuickPhotoQuote");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  tracked.length = 0;
});

type User = ReturnType<typeof userEvent.setup>;

async function fillContact(user: User) {
  await user.type(screen.getByLabelText("First name"), "Jordan");
  await user.type(screen.getByLabelText("Last name"), "Vega");
  await user.type(screen.getByRole("textbox", { name: "Email" }), "jordan@example.com");
}

describe("QuickPhotoQuote", () => {
  it("asks what they're selling first, before any personal details", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);

    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What are you selling?" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /what do you have/i })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Binders or a collection" })).not.toBeChecked();
    expect(screen.queryByLabelText("First name")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Email" })).not.toBeInTheDocument();
    // Nobody is assumed to want a meetup or shipping unless the page says so.
    expect(screen.getByRole("radio", { name: "Not sure yet" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    expect(screen.getByRole("alert")).toHaveTextContent("Pick what kind of cards you have — “A mix / not sure” is fine.");
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("moves to step 2 with a recap of the answers, and Change keeps them", async () => {
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "Binders or a collection" }));
    await user.click(screen.getByRole("checkbox", { name: "Commander or other decks" }));
    await user.click(screen.getByRole("radio", { name: "1,000–5,000 cards" }));
    await user.type(screen.getByLabelText(/anything we should know/i), "Mostly 2010s");
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));

    expect(screen.getByText("Step 2 of 2")).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: "Where should we send your offer?" });
    expect(heading).toHaveFocus();
    expect(screen.getByText("Binders or a collection, Commander or other decks, 1,000–5,000 cards, plus your note")).toBeInTheDocument();
    expect(screen.getByLabelText("First name")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("heading", { name: "What are you selling?" })).toHaveFocus();
    expect(screen.getByRole("checkbox", { name: "Binders or a collection" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Commander or other decks" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "1,000–5,000 cards" })).toBeChecked();
    expect(screen.getByLabelText(/anything we should know/i)).toHaveValue("Mostly 2010s");

    // Unticking a type works too.
    await user.click(screen.getByRole("checkbox", { name: "Commander or other decks" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    expect(screen.getByText("Binders or a collection, 1,000–5,000 cards, plus your note")).toBeInTheDocument();
  });

  it("asks two questions on step 1, then Next — everything else is folded away", async () => {
    const user = userEvent.setup();
    const { container } = render(<QuickPhotoQuote />);
    const more = container.querySelector("details.gg-qq__more")!;
    expect(more).not.toHaveAttribute("open");
    // Meet up or ship, and the note, live in the optional section now.
    expect(more).toContainElement(screen.getByRole("group", { name: "Meet up or ship?" }));
    expect(more).toContainElement(screen.getByLabelText(/anything we should know/i));
    const size = screen.getByRole("group", { name: "About how many cards?" });
    expect(more).not.toContainElement(size);
    // Next follows straight on from the size question: nothing to answer in between.
    const next = screen.getByRole("button", { name: /next: where to send your offer/i });
    const between = [...container.querySelectorAll("fieldset, input, textarea, select")].filter(
      (el) => !more.contains(el) && !size.contains(el) && size.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && el.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(between).toEqual([]);
    // Picking something says how little is left.
    expect(screen.getByText("Free, with no obligation to sell. No account needed.")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "500–1,000 cards" }));
    expect(screen.getByText(/That’s all we need to start\. The last step takes about a minute — photos are optional\./)).toBeInTheDocument();
  });

  it("asks for name and email first on step 2, with photos clearly optional after", async () => {
    const user = userEvent.setup();
    const { container } = render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "Binders or a collection" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    const email = screen.getByRole("textbox", { name: "Email" });
    const photos = screen.getByText("Photos of your cards (optional, for a faster offer)");
    expect(email.compareDocumentPosition(photos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/No photos handy\? Send it anyway — we’ll ask if we need a closer look\./)).toBeInTheDocument();
    // How to reach them only matters once there's a phone.
    expect(screen.queryByRole("group", { name: "Best way to reach you" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^phone \(optional/i), "314-555-0100");
    expect(screen.getByRole("group", { name: "Best way to reach you" })).toBeInTheDocument();
    // A meetup is possible ("not sure yet"), so the ZIP is offered.
    expect(container.querySelector("#qq-zip")).not.toBeNull();
  });

  it("replies the way they chose once they give a phone, and by email if they take it back", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, referenceNumber: "GG-S-100050" }) }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "Bulk rares" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    await fillContact(user);
    await user.type(screen.getByLabelText(/^phone \(optional/i), "314-555-0100");
    await user.click(screen.getByRole("radio", { name: "Text" }));
    await user.clear(screen.getByLabelText(/^phone \(optional/i));
    await user.click(screen.getByRole("checkbox", { name: /i confirm that i own/i }));
    await user.click(screen.getByRole("button", { name: "Get my free offer" }));
    expect(await screen.findByText("GG-S-100050")).toBeInTheDocument();
    expect(screen.getByText(/we reply by email with an offer/i)).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).contact).toMatchObject({ phone: "", preferredContactMethod: "email" });
  });

  it("skips the meetup ZIP for someone shipping", async () => {
    const user = userEvent.setup();
    const { container } = render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "Bulk rares" }));
    await user.click(screen.getByRole("radio", { name: "Ship my cards" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    expect(screen.getByText("Bulk rares, Ship my cards")).toBeInTheDocument();
    expect(container.querySelector("#qq-zip")).toBeNull();
  });

  it("takes a note on its own as the answer to step 1", async () => {
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    await user.type(screen.getByLabelText(/anything we should know/i), "A shoebox of old cards from my uncle");
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    expect(screen.getByText("“A shoebox of old cards from my uncle”")).toBeInTheDocument();
  });

  it("won't send anything until the seller confirms they can sell the items", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "Bulk commons & uncommons" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    await fillContact(user);
    await user.click(screen.getByRole("button", { name: "Get my free offer" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/own or are authorized/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("needs a name and a valid email before sending", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "Sealed product" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    await user.type(screen.getByLabelText("First name"), "Jordan");
    await user.type(screen.getByLabelText("Last name"), "Vega");
    await user.type(screen.getByRole("textbox", { name: "Email" }), "jordan@");
    await user.click(screen.getByRole("checkbox", { name: /i confirm that i own/i }));
    await user.click(screen.getByRole("button", { name: "Get my free offer" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/valid email address/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates a normal sell submission tagged quick_quote with what they picked, and shows the reference number", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, referenceNumber: "GG-S-100042" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote defaultHandoff="local" />);
    expect(screen.getByRole("radio", { name: "Meet up in person" })).toBeChecked();

    await user.click(screen.getByRole("checkbox", { name: "Binders or a collection" }));
    await user.click(screen.getByRole("radio", { name: "1,000–5,000 cards" }));
    await user.type(screen.getByLabelText(/anything we should know/i), "Two binders from the 2000s");
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    expect(screen.getByText("Binders or a collection, 1,000–5,000 cards, Meet up in person, plus your note")).toBeInTheDocument();

    await fillContact(user);
    await user.click(screen.getByRole("checkbox", { name: /i confirm that i own/i }));
    await user.click(screen.getByRole("button", { name: "Get my free offer" }));

    expect(await screen.findByText("GG-S-100042")).toBeInTheDocument();
    // Progress tracking recorded this start as sent — with no names, email or notes in it.
    expect(tracked.at(-1)).toMatchObject({ t: "f", f: "quick_quote", s: 2, ok: true });
    expect(JSON.stringify(tracked)).not.toMatch(/@example\.com/);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe("/api/sell/submit");
    expect(JSON.parse(init.body)).toMatchObject({
      source: "quick_quote",
      agreedToTerms: true,
      partnerConsent: false,
      cards: [],
      photos: [],
      contact: {
        firstName: "Jordan",
        lastName: "Vega",
        email: "jordan@example.com",
        preferredContactMethod: "email",
        transactionPreference: "local",
      },
      collection: {
        collectionTypes: ["binder_collection"],
        collectionSize: "1000_to_5000",
        notes: "Two binders from the 2000s",
      },
    });
  });

  it("shows the server's message when the submission fails, and keeps what was typed", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 429,
      json: async () => ({ ok: false, message: "Too many submissions. Please try again later." }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    await user.click(screen.getByRole("checkbox", { name: "A few valuable cards" }));
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    await fillContact(user);
    await user.click(screen.getByRole("checkbox", { name: /i confirm that i own/i }));
    await user.click(screen.getByRole("button", { name: "Get my free offer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Too many submissions. Please try again later.");
    expect(screen.getByLabelText("First name")).toHaveValue("Jordan");
    expect(screen.getByRole("button", { name: "Get my free offer" })).toBeEnabled();
  });

  it("starts from what the page already knows", async () => {
    render(<QuickPhotoQuote bulkFirst defaultCards={12000} />);
    // Bulk leads, but which kind is the seller's to say.
    expect(screen.getAllByRole("checkbox").slice(0, 2).map((c) => c.parentElement?.textContent)).toEqual([
      "Bulk commons & uncommons",
      "Bulk rares",
    ]);
    expect(screen.getByRole("checkbox", { name: "Bulk commons & uncommons" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Bulk rares" })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "10,000+ cards" })).toBeChecked();
    expect(screen.getByLabelText(/roughly how many/i)).toHaveValue("12,000");
    // A different size means the calculator's count was wrong.
    await userEvent.setup().click(screen.getByRole("radio", { name: "Under 100 cards" }));
    expect(screen.queryByLabelText(/roughly how many/i)).not.toBeInTheDocument();
  });

  it("only asks how many for the biggest collections", async () => {
    const user = userEvent.setup();
    render(<QuickPhotoQuote />);
    expect(screen.queryByLabelText(/roughly how many/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "10,000+ cards" }));
    expect(screen.getByLabelText(/roughly how many/i)).toBeInTheDocument();
  });

  it("sends the optional details when they're given, without needing a note or photos", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, referenceNumber: "GG-S-100043" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<QuickPhotoQuote bulkFirst />);
    await user.click(screen.getByRole("checkbox", { name: "Bulk commons & uncommons" }));
    await user.click(screen.getByRole("checkbox", { name: "Bulk rares" }));
    await user.click(screen.getByRole("radio", { name: "10,000+ cards" }));
    await user.type(screen.getByLabelText(/roughly how many/i), "40,000");
    await user.click(screen.getByText("Add a note or more detail (optional)"));
    await user.click(screen.getByRole("checkbox", { name: "1990s" }));
    await user.click(screen.getByRole("radio", { name: "Unsorted" }));
    await user.type(screen.getByLabelText(/have a price in mind/i), "$250");
    await user.click(screen.getByRole("button", { name: /next: where to send your offer/i }));
    await fillContact(user);
    await user.click(screen.getByRole("checkbox", { name: /i confirm that i own/i }));
    await user.click(screen.getByRole("button", { name: "Get my free offer" }));
    expect(await screen.findByText("GG-S-100043")).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).collection).toMatchObject({
      collectionTypes: ["bulk_cards", "bulk_rares"],
      collectionEras: ["1990s"],
      estimatedCardCount: 40000,
      sortedState: "unsorted",
      askingPriceCents: 25000,
      notes: "",
    });
    // What was typed stays out of the progress records.
    expect(JSON.stringify(tracked)).not.toMatch(/40,000|250/);
  });
});
