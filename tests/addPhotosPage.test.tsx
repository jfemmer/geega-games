// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// /add-photos?r=…&t=… — a seller adds photos to the partner request they
// already sent. The link is the key; photos upload like the form's, and
// "Send" attaches them to the request.

const LEAD = "7c02a1e1-d133-492a-be4f-f41b239a9e4f";
let query = new URLSearchParams(`r=${LEAD}&t=TOKEN`);
vi.mock("../src/store/lib/router", () => ({
  useRouter: () => ({ navigate: () => {}, path: "/add-photos", query }),
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("../src/store/lib/useSEO", () => ({ useSEO: () => {} }));
vi.mock("../src/store/lib/sellApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/store/lib/sellApi")>();
  return {
    ...actual,
    uploadSellPhoto: vi.fn(async (draftId: string, photo: { originalFilename: string }) => `${draftId}/x-${photo.originalFilename}`),
  };
});

const LEAD_VIEW = {
  referenceNumber: "GG-R-100005",
  firstName: "Sam",
  categories: ["one_piece"],
  photoCount: 0,
  maxPhotos: 30,
  closed: false,
};

const fetchMock = vi.fn();
function respond(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);
}

const { default: AddPhotosPage } = await import("../src/store/pages/AddPhotosPage");

beforeEach(() => {
  query = new URLSearchParams(`r=${LEAD}&t=TOKEN`);
  vi.stubGlobal("fetch", fetchMock);
  if (!URL.createObjectURL) {
    Object.assign(URL, { createObjectURL: () => "blob:preview", revokeObjectURL: () => {} });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("AddPhotosPage", () => {
  it("opens the request from the link and sends the photos to it", async () => {
    fetchMock.mockImplementationOnce(() => respond(200, { ok: true, lead: LEAD_VIEW }));
    const user = userEvent.setup();
    const { container } = render(<AddPhotosPage />);

    expect(await screen.findByText(/GG-R-100005/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/referral-lead-photos?r=${LEAD}&t=TOKEN`);
    expect(screen.getByText(/to sell One Piece cards/)).toBeInTheDocument();
    expect(screen.getByText(/alt arts, manga rares/i)).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "Send photos" });
    expect(send).toBeDisabled();

    const input = container.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
    await user.upload(input, [
      new File(["a"], "box.jpg", { type: "image/jpeg" }),
      new File(["b"], "alts.jpg", { type: "image/jpeg" }),
    ]);
    const sendTwo = await screen.findByRole("button", { name: "Send 2 photos" });

    fetchMock.mockImplementationOnce(() => respond(200, { ok: true, added: 2, skipped: 0, photoCount: 2, maxPhotos: 30 }));
    await user.click(sendTwo);

    expect(await screen.findByRole("heading", { name: /we got your photos/i })).toBeInTheDocument();
    expect(screen.getByText(/2 photos added to GG-R-100005/)).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[1] as [string, { method: string; body: string }];
    expect(url).toBe("/api/referral-lead-photos");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ r: LEAD, t: "TOKEN" });
    expect(body.photos).toEqual([{ path: `${body.draftId}/x-box.jpg` }, { path: `${body.draftId}/x-alts.jpg` }]);

    // "Add more photos" starts a fresh batch, counting what's already there.
    await user.click(screen.getByRole("button", { name: "Add more photos" }));
    expect(screen.getByText(/It has 2 photos so far/)).toBeInTheDocument();
    expect(screen.getByText("Room for 28 photos more")).toBeInTheDocument();
  });

  it("explains a bad link and offers email instead", async () => {
    fetchMock.mockImplementationOnce(() => respond(403, { ok: false, message: "This link doesn't work." }));
    render(<AddPhotosPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("This link doesn't work.");
    expect(screen.getByRole("link", { name: /support@/ })).toBeInTheDocument();
  });

  it("doesn't call the server when the link is missing its token", async () => {
    query = new URLSearchParams(`r=${LEAD}`);
    render(<AddPhotosPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/missing a piece/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says when the request is closed, with no upload", async () => {
    fetchMock.mockImplementationOnce(() => respond(200, { ok: true, lead: { ...LEAD_VIEW, closed: true } }));
    const { container } = render(<AddPhotosPage />);
    expect(await screen.findByText(/this request is closed/i)).toBeInTheDocument();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it("says when the request is already full", async () => {
    fetchMock.mockImplementationOnce(() => respond(200, { ok: true, lead: { ...LEAD_VIEW, photoCount: 30 } }));
    const { container } = render(<AddPhotosPage />);
    expect(await screen.findByText(/the most it can hold/i)).toBeInTheDocument();
    expect(container.querySelector('input[type="file"]')).toBeNull();
  });

  it("shows the server's reason when saving fails, and keeps the photos", async () => {
    fetchMock.mockImplementationOnce(() => respond(200, { ok: true, lead: LEAD_VIEW }));
    const user = userEvent.setup();
    const { container } = render(<AddPhotosPage />);
    await screen.findByText(/GG-R-100005/);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(["a"], "box.jpg", { type: "image/jpeg" }));
    fetchMock.mockImplementationOnce(() => respond(409, { ok: false, message: "This request is closed, so it can't take more photos." }));
    await user.click(await screen.findByRole("button", { name: "Send 1 photo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/closed/);
    expect(screen.getByText("1 photo ready to send")).toBeInTheDocument();
  });

  it("says photos were asked for when the request is waiting on them", async () => {
    fetchMock.mockImplementationOnce(() => respond(200, { ok: true, lead: { ...LEAD_VIEW, photoCount: 2, photosRequested: true } }));
    render(<AddPhotosPage />);
    expect(await screen.findByText(/we need a few more photos so a partner store can make you an offer/i)).toBeInTheDocument();
  });
});
