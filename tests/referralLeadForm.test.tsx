// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

// Photo uploads go straight to Storage; here they "land" at a made-up path.
vi.mock("../src/store/lib/sellApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/store/lib/sellApi")>();
  return {
    ...actual,
    uploadSellPhoto: vi.fn(async (draftId: string, photo: { originalFilename: string }) => `${draftId}/x-${photo.originalFilename}`),
  };
});

const { default: ReferralLeadForm } = await import("../src/store/components/ReferralLeadForm");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  tracked.length = 0;
});

function renderForm() {
  return render(
    <ReferralLeadForm
      category="one_piece"
      descriptionPlaceholder="What do you have?"
      sourcePath="/sell-one-piece-cards"
    />,
  );
}

async function fillRequired(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/what do you have/i), "A booster box and some alt arts");
  await user.type(screen.getByLabelText(/^first name/i), "Sam");
  await user.type(screen.getByRole("textbox", { name: "Email" }), "sam@example.com");
}

describe("ReferralLeadForm", () => {
  it("starts with the page's own category ticked", () => {
    renderForm();
    expect(screen.getByRole("checkbox", { name: "One Piece cards" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Pokémon cards" })).not.toBeChecked();
  });

  it("won't send anything until the seller agrees to share with the buying partner", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderForm();
    await fillRequired(user);
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/share your details/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the lead and shows the reference number", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, referenceNumber: "GG-R-100007" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderForm();
    await fillRequired(user);
    await user.click(screen.getByRole("checkbox", { name: "Video games & consoles" }));
    await user.click(screen.getByRole("checkbox", { name: /i own these items/i }));
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));
    // No photos: the form asks once before sending.
    await user.click(screen.getByRole("button", { name: /send without photos/i }));

    expect(await screen.findByText("GG-R-100007")).toBeInTheDocument();
    // Progress tracking recorded this start as sent — with no names, email or notes in it.
    expect(tracked.at(-1)).toMatchObject({ t: "f", f: "referral", s: 1, ok: true });
    expect(JSON.stringify(tracked)).not.toMatch(/@example\.com/);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe("/api/referral-leads");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      categories: ["one_piece", "video_games"],
      description: "A booster box and some alt arts",
      consent: true,
      sourcePath: "/sell-one-piece-cards",
      contact: { firstName: "Sam", email: "sam@example.com", preferredContactMethod: "email" },
      website: "",
    });
  });

  it("asks for photos up front, with tips for what they're selling", async () => {
    const user = userEvent.setup();
    renderForm();
    expect(screen.getByRole("heading", { name: "Add photos" })).toBeInTheDocument();
    expect(screen.getByText("Recommended")).toBeInTheDocument();
    expect(screen.getByText(/one photo of everything together/i)).toBeInTheDocument();
    expect(screen.getByText(/alt arts, manga rares/i)).toBeInTheDocument();
    expect(screen.queryByText(/game cases with the spines/i)).not.toBeInTheDocument();
    // Tips follow the categories ticked.
    await user.click(screen.getByRole("checkbox", { name: "Video games & consoles" }));
    expect(screen.getByText(/game cases with the spines/i)).toBeInTheDocument();
  });

  it("nudges once when sent without photos, and 'Add photos' opens the picker", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { container } = renderForm();
    const picker = container.querySelector<HTMLInputElement>("#rl-photo-input");
    expect(picker).not.toBeNull();
    const openPicker = vi.spyOn(picker as HTMLInputElement, "click");

    await fillRequired(user);
    await user.click(screen.getByRole("checkbox", { name: /i own these items/i }));
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/no photos yet/i);
    await user.click(screen.getByRole("button", { name: "Add photos" }));
    expect(openPicker).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("doesn't nudge before the required fields are fixed", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/tell us a little about what you have/i);
    expect(screen.queryByText(/no photos yet/i)).not.toBeInTheDocument();
  });

  it("sends on the second press after the nudge, then offers the add-photos link", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        referenceNumber: "GG-R-100008",
        addPhotosUrl: "/add-photos?r=11111111-2222-3333-4444-555555555555&t=tok",
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderForm();
    await fillRequired(user);
    await user.click(screen.getByRole("checkbox", { name: /i own these items/i }));
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));

    expect(await screen.findByText("GG-R-100008")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const link = screen.getByRole("link", { name: "Add photos" });
    expect(link).toHaveAttribute("href", "/add-photos?r=11111111-2222-3333-4444-555555555555&t=tok");
    expect(screen.getByText(/with a link to add photos any time/i)).toBeInTheDocument();
  });

  it("leaves the add-photos link out when the server didn't send one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, referenceNumber: "GG-R-100009", addPhotosUrl: null }) })),
    );
    const user = userEvent.setup();
    renderForm();
    await fillRequired(user);
    await user.click(screen.getByRole("checkbox", { name: /i own these items/i }));
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));
    await user.click(screen.getByRole("button", { name: /send without photos/i }));
    expect(await screen.findByText("GG-R-100009")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /add (more )?photos/i })).not.toBeInTheDocument();
  });

  it("sends straight away with photos, and the thank-you offers to add more", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:preview", revokeObjectURL: () => {} }));
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, referenceNumber: "GG-R-100010", addPhotosUrl: "/add-photos?r=a&t=b" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { container } = renderForm();
    await fillRequired(user);
    const picker = container.querySelector<HTMLInputElement>("#rl-photo-input") as HTMLInputElement;
    await user.upload(picker, new File(["x"], "binder.jpg", { type: "image/jpeg" }));
    expect(await screen.findByText("1 photo ready to send")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /i own these items/i }));
    await user.click(screen.getByRole("button", { name: /request my free offer/i }));

    expect(await screen.findByText("GG-R-100010")).toBeInTheDocument();
    expect(screen.queryByText(/no photos yet/i)).not.toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    const body = JSON.parse(init.body);
    expect(body.photos).toEqual([{ path: `${body.draftId}/x-binder.jpg` }]);
    expect(screen.getByRole("link", { name: "Add more photos" })).toHaveAttribute("href", "/add-photos?r=a&t=b");
    expect(screen.queryByRole("link", { name: "Add photos" })).not.toBeInTheDocument();
  });
});
